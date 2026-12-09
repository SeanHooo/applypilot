"""Regression eval for ApplyPilot.

Runs the full LangGraph flow on the golden JDs, auto-approves the HITL step,
and scores keyword coverage / unsupported claims / latency.

Usage:
    cd backend && uv run python evals/run_eval.py
"""

from __future__ import annotations

import asyncio
import json
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from langgraph.types import Command

from app.config import Settings
from app.graph import build_graph
from app.llm import LLM

GOLDEN = Path(__file__).with_name("golden.jsonl")


async def run_case(graph, case: dict[str, Any], resume: str) -> dict[str, Any]:
    jd_path = ROOT / case["jd_file"]
    jd = jd_path.read_text(encoding="utf-8")
    thread_id = f"eval-{case['id']}-{int(time.time() * 1000)}"
    config = {
        "configurable": {"thread_id": thread_id, "resume_text": resume}
    }
    state = {
        "run_id": thread_id,
        "jd_text": jd,
        "revision_count": 0,
        "usage": {"input_tokens": 0, "output_tokens": 0},
    }

    started = time.time()
    async for update in graph.astream(state, config=config, stream_mode="updates"):
        if "__interrupt__" in update:
            await _resume(graph, config)
            break
    elapsed = time.time() - started

    snapshot = await graph.aget_state(config)
    values = snapshot.values or {}
    artifacts = values.get("artifacts") or {}
    critique = values.get("critique") or {}
    text = artifacts.get("tailored_resume", "").lower()

    expected = case.get("expect_keywords") or []
    hits = [keyword for keyword in expected if keyword.lower() in text]
    coverage = round(100 * len(hits) / len(expected), 1) if expected else 0.0
    issues = critique.get("issues") or []
    high_issues = [issue for issue in issues if issue.get("severity") == "high"]

    failures = []
    if coverage < case.get("min_keyword_coverage", 50):
        failures.append(f"coverage {coverage} < {case['min_keyword_coverage']}")
    if len(high_issues) > case.get("max_high_issues", 3):
        failures.append(f"{len(high_issues)} high issues")
    if elapsed > case.get("max_seconds", 240):
        failures.append(f"latency {elapsed:.0f}s")

    return {
        "id": case["id"],
        "coverage": coverage,
        "score": critique.get("score", 0),
        "high_issues": len(high_issues),
        "keywords_hit": hits,
        "seconds": round(elapsed, 1),
        "usage": values.get("usage"),
        "failures": failures,
        "resume_preview": artifacts.get("tailored_resume", "")[:160],
    }


async def _resume(graph, config) -> None:
    async for _update in graph.astream(
        Command(resume={"decision": "approve", "notes": ""}),
        config=config,
        stream_mode="updates",
    ):
        pass


async def main() -> int:
    settings = Settings()
    resume_path = settings.resume_path
    if not resume_path.exists():
        print(f"resume not found: {resume_path}")
        return 1
    resume = resume_path.read_text(encoding="utf-8")

    cases = [
        json.loads(line)
        for line in GOLDEN.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]

    db_path = Path(tempfile.gettempdir()) / "applypilot-eval.db"
    for suffix in ("", "-wal", "-shm"):
        Path(str(db_path) + suffix).unlink(missing_ok=True)

    results = []
    async with AsyncSqliteSaver.from_conn_string(str(db_path)) as saver:
        graph = build_graph(LLM(settings), settings, saver)
        for case in cases:
            print(f"running {case['id']} …")
            results.append(await run_case(graph, case, resume))

    print()
    print(f"{'case':22} {'cov%':>6} {'score':>6} {'high':>5} {'sec':>6}  result")
    for result in results:
        ok = not result["failures"]
        print(
            f"{result['id']:22} {result['coverage']:>6} {result['score']:>6} "
            f"{result['high_issues']:>5} {result['seconds']:>6}  "
            f"{'PASS' if ok else 'FAIL ' + '; '.join(result['failures'])}"
        )

    out = Path(__file__).with_name("results.json")
    out.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nwrote {out}")
    return 0 if all(not result["failures"] for result in results) else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
