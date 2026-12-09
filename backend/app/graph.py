from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, TypedDict

import httpx
from bs4 import BeautifulSoup
from langchain_core.runnables import RunnableConfig
from langgraph.graph import END, START, StateGraph
from langgraph.types import interrupt

from . import prompts
from .config import Settings
from .llm import LLM, add_usage
from .retrieval import format_evidence, retrieve
from .safety import assert_public_url

MAX_JD_CHARS = 12_000


class AgentState(TypedDict, total=False):
    run_id: str
    jd_text: str
    jd_url: str
    analysis: dict[str, Any]
    evidence: list[dict[str, Any]]
    gap: dict[str, Any]
    draft: dict[str, Any]
    critique: dict[str, Any]
    revision_count: int
    decision: dict[str, Any]
    artifacts: dict[str, Any]
    usage: dict[str, int]
    error: str


def _as_dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _evidence_text(state: AgentState) -> str:
    items = state.get("evidence") or []
    if not items:
        return "（没有检索到可用素材）"
    return "\n".join(
        f"[{item.get('id')}] {item.get('section')} | {item.get('text')}"
        for item in items
    )


def _normalize_draft(value: Any) -> dict[str, Any]:
    data = _as_dict(value)
    bullets = []
    for item in data.get("bullets") or []:
        if isinstance(item, str):
            bullets.append({"text": item, "evidence_ids": []})
        elif isinstance(item, dict) and item.get("text"):
            ids = item.get("evidence_ids") or []
            bullets.append(
                {
                    "text": str(item["text"]).strip(),
                    "evidence_ids": [str(i) for i in ids if i],
                }
            )
    return {
        "headline": str(data.get("headline") or "").strip(),
        "summary": str(data.get("summary") or "").strip(),
        "bullets": bullets,
        "cover_letter": str(data.get("cover_letter") or "").strip(),
        "keywords_used": [str(k) for k in (data.get("keywords_used") or []) if k],
        "full_resume": str(data.get("full_resume") or "").strip(),
    }


INVENTED_SECTION_MARKERS = ("技能", "技术栈", "技术能力", "语言能力", "工具")


def _strip_invented_sections(full_resume: str, resume_text: str) -> str:
    """Drop a skills section the model invented when the source has none."""
    if not full_resume:
        return full_resume
    if any(marker in resume_text for marker in INVENTED_SECTION_MARKERS):
        return full_resume
    kept: list[str] = []
    skipping = False
    for line in full_resume.splitlines():
        if line.startswith("## "):
            title = line[3:].strip()
            if any(marker in title for marker in INVENTED_SECTION_MARKERS):
                skipping = True
                continue
            skipping = False
        if not skipping:
            kept.append(line)
    return "\n".join(kept).strip()


def _normalize_critique(value: Any) -> dict[str, Any]:
    data = _as_dict(value)
    issues = []
    for item in data.get("issues") or []:
        if isinstance(item, dict):
            issues.append(
                {
                    "type": str(item.get("type") or "general"),
                    "severity": str(item.get("severity") or "medium"),
                    "message": str(item.get("message") or ""),
                    "fix": str(item.get("fix") or ""),
                }
            )
    return {
        "score": int(data.get("score") or 0),
        "keyword_coverage": int(data.get("keyword_coverage") or 0),
        "issues": issues,
        "verdict": "revise" if data.get("verdict") == "revise" else "approve",
    }


async def fetch_jd(url: str) -> str:
    assert_public_url(url)
    async with httpx.AsyncClient(
        follow_redirects=True,
        timeout=20.0,
        headers={
            "User-Agent": (
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"
            )
        },
    ) as client:
        response = await client.get(url)
        response.raise_for_status()
        if len(response.content) > 2_000_000:
            raise ValueError("页面超过 2MB，请直接粘贴 JD 文本")
        soup = BeautifulSoup(response.text, "html.parser")
        for tag in soup(["script", "style", "noscript", "nav", "footer", "header"]):
            tag.decompose()
        text = " ".join(soup.get_text(" ", strip=True).split())
        if len(text) < 80:
            raise ValueError("抓取到的正文太短，可能是登录页或动态渲染页面")
        return text


def _resume_from_config(config: Any) -> str:
    """Resume text travels in config so it never enters a checkpoint."""
    configurable = config.get("configurable", {}) if config else {}
    return str(configurable.get("resume_text") or "")


def build_artifacts(state: AgentState) -> dict[str, Any]:
    draft = _normalize_draft(state.get("draft"))
    critique = _normalize_critique(state.get("critique"))
    gap = _as_dict(state.get("gap"))
    analysis = _as_dict(state.get("analysis"))

    bullet_lines = []
    for bullet in draft["bullets"]:
        refs = ", ".join(bullet["evidence_ids"])
        suffix = f"  _({refs})_" if refs else ""
        bullet_lines.append(f"- {bullet['text']}{suffix}")

    tailored_resume = "\n".join(
        [
            "# 夏义豪",
            draft["headline"],
            "",
            draft["summary"],
            "",
            "## 与岗位对齐的要点",
            *bullet_lines,
        ]
    ).strip()

    matched_lines = [
        f"- **{item.get('requirement', '')}** ← {', '.join(item.get('evidence_ids') or [])}：{item.get('note', '')}"
        for item in gap.get("matched") or []
        if isinstance(item, dict)
    ]
    gap_lines = [
        f"- **{item.get('requirement', '')}**（{item.get('severity', 'medium')}）：{item.get('note', '')}"
        for item in gap.get("gaps") or []
        if isinstance(item, dict)
    ]
    gap_markdown = "\n".join(
        [
            "## 覆盖的要求",
            *(matched_lines or ["- 无"]),
            "",
            "## 差距与风险",
            *(gap_lines or ["- 无"]),
            "",
            f"**定位建议**：{gap.get('angle', '')}",
        ]
    ).strip()

    issues = critique.get("issues") or []
    issue_lines = [
        f"- [{item.get('severity')}] {item.get('type')}：{item.get('message')} → {item.get('fix')}"
        for item in issues
    ]
    critique_markdown = "\n".join(
        [
            f"**总分**：{critique.get('score', 0)} / 100",
            f"**关键词覆盖**：{critique.get('keyword_coverage', 0)}%",
            f"**结论**：{critique.get('verdict', '')}",
            "",
            "## Issues",
            *(issue_lines or ["- 无"]),
        ]
    ).strip()

    return {
        "tailored_resume": tailored_resume,
        "full_resume": draft["full_resume"],
        "cover_letter": draft["cover_letter"],
        "gap_analysis": gap_markdown,
        "critique": critique_markdown,
        "analysis": analysis,
        "revision_count": state.get("revision_count", 0),
        "generated_at": datetime.now(UTC).isoformat(),
    }


def build_graph(llm: LLM, settings: Settings, checkpointer: Any):
    async def ingest(state: AgentState) -> dict[str, Any]:
        jd_text = (state.get("jd_text") or "").strip()
        jd_url = (state.get("jd_url") or "").strip()
        if not jd_text and jd_url:
            jd_text = await fetch_jd(jd_url)
        if not jd_text:
            raise ValueError("请提供 JD 文本或 JD 链接")
        return {"jd_text": jd_text[:MAX_JD_CHARS]}

    async def analyze(state: AgentState) -> dict[str, Any]:
        analysis, usage = await llm.json(
            prompts.ANALYST_SYSTEM,
            prompts.analyze_prompt(state["jd_text"]),
            max_tokens=2000,
        )
        analysis = _as_dict(analysis)
        if not analysis.get("keywords"):
            analysis["keywords"] = [
                item
                for key in ("must_have", "nice_to_have")
                for item in (analysis.get(key) or [])
                if isinstance(item, str)
            ][:20]
        return {
            "analysis": analysis,
            "usage": add_usage(state.get("usage"), usage),
        }

    async def match(state: AgentState, config: RunnableConfig) -> dict[str, Any]:
        analysis = _as_dict(state.get("analysis"))
        resume_text = _resume_from_config(config)
        if not resume_text.strip():
            raise ValueError("请先在页面中添加本机简历")
        keywords = [
            str(item)
            for key in ("must_have", "nice_to_have", "keywords", "responsibilities")
            for item in (analysis.get(key) or [])
            if isinstance(item, str)
        ]
        chunks = retrieve(resume_text, keywords, top_k=10)
        evidence = [chunk.as_dict() for chunk in chunks]
        gap, usage = await llm.json(
            prompts.ANALYST_SYSTEM,
            prompts.match_prompt(analysis, format_evidence(chunks)),
            max_tokens=3000,
        )
        return {
            "evidence": evidence,
            "gap": _as_dict(gap),
            "usage": add_usage(state.get("usage"), usage),
        }

    async def draft(state: AgentState, config: RunnableConfig) -> dict[str, Any]:
        resume_text = _resume_from_config(config)
        draft_value, usage = await llm.json(
            prompts.WRITER_SYSTEM,
            prompts.draft_prompt(
                _as_dict(state.get("analysis")),
                _as_dict(state.get("gap")),
                _evidence_text(state),
                resume_text,
            ),
            max_tokens=5000,
        )
        draft_data = _normalize_draft(draft_value)
        draft_data["full_resume"] = _strip_invented_sections(
            draft_data["full_resume"], resume_text
        )
        if not draft_data["full_resume"]:
            draft_data["full_resume"] = resume_text.strip()
        return {
            "draft": draft_data,
            "usage": add_usage(state.get("usage"), usage),
        }

    async def critique(state: AgentState, config: RunnableConfig) -> dict[str, Any]:
        value, usage = await llm.json(
            prompts.CRITIC_SYSTEM,
            prompts.critique_prompt(
                _normalize_draft(state.get("draft")),
                _evidence_text(state),
                _resume_from_config(config),
            ),
            max_tokens=2000,
        )
        return {
            "critique": _normalize_critique(value),
            "usage": add_usage(state.get("usage"), usage),
        }

    async def revise(state: AgentState, config: RunnableConfig) -> dict[str, Any]:
        decision = _as_dict(state.get("decision"))
        value, usage = await llm.json(
            prompts.WRITER_SYSTEM,
            prompts.revise_prompt(
                _normalize_draft(state.get("draft")),
                _normalize_critique(state.get("critique")),
                _evidence_text(state),
                _resume_from_config(config),
                str(decision.get("notes") or ""),
            ),
            max_tokens=5000,
        )
        resume_text = _resume_from_config(config)
        draft_data = _normalize_draft(value)
        draft_data["full_resume"] = _strip_invented_sections(
            draft_data["full_resume"], resume_text
        )
        if not draft_data["full_resume"]:
            draft_data["full_resume"] = resume_text.strip()
        return {
            "draft": draft_data,
            "revision_count": int(state.get("revision_count") or 0) + 1,
            "usage": add_usage(state.get("usage"), usage),
        }

    async def approval(state: AgentState) -> dict[str, Any]:
        payload = {
            "draft": _normalize_draft(state.get("draft")),
            "critique": _normalize_critique(state.get("critique")),
            "gap": _as_dict(state.get("gap")),
            "revision_count": int(state.get("revision_count") or 0),
        }
        decision = interrupt(payload)
        return {"decision": _as_dict(decision)}

    async def finalize(state: AgentState) -> dict[str, Any]:
        return {"artifacts": build_artifacts(state)}

    def route_after_critique(state: AgentState) -> str:
        critique_value = _normalize_critique(state.get("critique"))
        revisions = int(state.get("revision_count") or 0)
        if (
            settings.auto_revise
            and critique_value["verdict"] == "revise"
            and revisions < 1
        ):
            return "revise"
        return "approval"

    def route_after_approval(state: AgentState) -> str:
        decision = _as_dict(state.get("decision"))
        revisions = int(state.get("revision_count") or 0)
        if decision.get("decision") == "revise" and revisions < 3:
            return "revise"
        return "finalize"

    graph = StateGraph(AgentState)
    graph.add_node("ingest", ingest)
    graph.add_node("analyze", analyze)
    graph.add_node("match", match)
    graph.add_node("draft", draft)
    graph.add_node("critique", critique)
    graph.add_node("revise", revise)
    graph.add_node("approval", approval)
    graph.add_node("finalize", finalize)

    graph.add_edge(START, "ingest")
    graph.add_edge("ingest", "analyze")
    graph.add_edge("analyze", "match")
    graph.add_edge("match", "draft")
    graph.add_edge("draft", "critique")
    graph.add_conditional_edges(
        "critique",
        route_after_critique,
        {"revise": "revise", "approval": "approval"},
    )
    graph.add_edge("revise", "critique")
    graph.add_conditional_edges(
        "approval",
        route_after_approval,
        {"revise": "revise", "finalize": "finalize"},
    )
    graph.add_edge("finalize", END)

    return graph.compile(checkpointer=checkpointer)
