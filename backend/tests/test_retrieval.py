from app.retrieval import format_evidence, retrieve, split_resume

RESUME = """# 夏义豪
**全栈开发工程师 · 3 年+**

### 工作经历

**A 公司 | 全栈开发工程师**
*2025.11 — 2026.09*
* 用 TypeScript + React 开发 Agent 协作平台，交付会话时间线。
* 用 Node.js + Fastify 编写本地守护进程，SQLite 持久化会话。

### 近期项目

**SeaWork — 多端 AI Agent 工具**
`TypeScript` · `Fastify` · `SQLite` | *2026.04 — 2026.09*
* 实现增量索引搜索，约 100 会话从 3s 降至 2s。
* 重构冷启动，性能从 6.4s 降至 3.5s。
"""


def test_split_resume_has_unique_ids() -> None:
    chunks = split_resume(RESUME)
    assert len(chunks) >= 6
    assert len({chunk.id for chunk in chunks}) == len(chunks)


def test_retrieve_prefers_matching_evidence() -> None:
    ranked = retrieve(RESUME, ["TypeScript", "Agent", "Fastify"], top_k=5)
    assert ranked
    assert "TypeScript" in ranked[0].text or "Fastify" in ranked[0].text
    assert ranked[0].score > 0


def test_retrieve_handles_chinese_keywords() -> None:
    ranked = retrieve(RESUME, ["性能", "冷启动"], top_k=3)
    assert any("性能" in chunk.text or "冷启动" in chunk.text for chunk in ranked)


def test_format_evidence_contains_ids() -> None:
    chunks = retrieve(RESUME, ["SQLite"], top_k=2)
    rendered = format_evidence(chunks)
    assert f"[{chunks[0].id}]" in rendered
