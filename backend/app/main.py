from __future__ import annotations

import json
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from langgraph.types import Command
from pydantic import BaseModel, Field, field_validator

from .config import Settings
from .graph import build_graph
from .llm import LLM, LLMCredentials, LLMError, resolve_credentials
from .store import RunStore

APP_VERSION = "0.1.0"


def sse(event: str, payload: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _interrupt_payload(output: Any) -> dict[str, Any]:
    items = output if isinstance(output, (list, tuple)) else [output]
    if not items:
        return {}
    first = items[0]
    value = getattr(first, "value", None)
    if value is None and isinstance(first, dict):
        value = first.get("value") or first
    return value if isinstance(value, dict) else {"value": value}


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = Settings()
    settings.ensure_dirs()

    store = RunStore(settings.db_path)

    async with AsyncSqliteSaver.from_conn_string(str(settings.checkpoint_path)) as saver:
        app.state.settings = settings
        app.state.store = store
        app.state.saver = saver
        yield


app = FastAPI(title="ApplyPilot API", version=APP_VERSION, lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class LLMOverride(BaseModel):
    """Per-request model settings supplied by the browser.

    The key is used for this request only. It is never written to the runs
    table, the LangGraph checkpoint, or logs.
    """

    base_url: str | None = Field(default=None, max_length=500)
    api_key: str | None = Field(default=None, max_length=500)
    model: str | None = Field(default=None, max_length=120)

    @field_validator("base_url", "api_key", "model")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class StartRequest(BaseModel):
    jd_text: str = ""
    jd_url: str = ""
    resume_text: str | None = Field(default=None, max_length=200_000)
    llm: LLMOverride | None = None


class ApprovalRequest(BaseModel):
    decision: Literal["approve", "revise"]
    notes: str = Field(default="", max_length=2000)
    llm: LLMOverride | None = None


def _config(run_id: str, resume_text: str | None = None) -> dict[str, Any]:
    configurable: dict[str, Any] = {"thread_id": run_id}
    if resume_text:
        # Kept out of AgentState so it is not written to the checkpointer.
        configurable["resume_text"] = resume_text
    return {"configurable": configurable}


def _redact(message: str, secret: str | None) -> str:
    if secret and secret in message:
        return message.replace(secret, "***")
    return message


def _resolve_llm(settings: Settings, override: LLMOverride | None) -> LLM:
    credentials: LLMCredentials = resolve_credentials(
        settings,
        base_url=override.base_url if override else None,
        auth_token=override.api_key if override else None,
        model=override.model if override else None,
    )
    try:
        return LLM(settings, credentials)
    except LLMError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


async def stream_graph(
    request: Request,
    run_id: str,
    graph_input: Any,
    llm: LLM,
    resume_text: str | None = None,
) -> AsyncIterator[str]:
    settings: Settings = request.app.state.settings
    store: RunStore = request.app.state.store
    graph = build_graph(llm, settings, request.app.state.saver)
    config = _config(run_id, resume_text)

    try:
        async for update in graph.astream(
            graph_input, config=config, stream_mode="updates"
        ):
            if await request.is_disconnected():
                return
            for node, output in update.items():
                if node == "__interrupt__":
                    payload = _interrupt_payload(output)
                    store.update(
                        run_id,
                        status="awaiting_approval",
                        approval_json=payload,
                    )
                    yield sse(
                        "awaiting_approval",
                        {"run_id": run_id, **payload},
                    )
                    return
                safe_output = (
                    output if isinstance(output, dict) else {"value": output}
                )
                yield sse("node", {"run_id": run_id, "node": node, "output": safe_output})

        state = await graph.aget_state(config)
        values = state.values or {}
        artifacts = values.get("artifacts") or {}
        usage = values.get("usage") or {}
        store.update(
            run_id,
            status="completed",
            artifacts_json=artifacts,
            usage_json=usage,
            error="",
        )
        yield sse(
            "done",
            {
                "run_id": run_id,
                "artifacts": artifacts,
                "usage": usage,
                "revision_count": values.get("revision_count", 0),
            },
        )
    except Exception as exc:  # noqa: BLE001 - keep the stream open long enough to report
        message = _redact(str(exc), llm.auth_token)
        store.update(run_id, status="failed", error=message)
        yield sse("error", {"run_id": run_id, "message": message})


@app.get("/api/health")
async def health(request: Request) -> dict[str, Any]:
    settings: Settings = request.app.state.settings
    return {
        "ok": True,
        "version": APP_VERSION,
        "model": settings.model,
        "server_llm_configured": bool(settings.anthropic_auth_token),
    }


@app.get("/api/meta")
async def meta(request: Request) -> dict[str, Any]:
    settings: Settings = request.app.state.settings
    return {
        "version": APP_VERSION,
        "model": settings.model,
        "base_url": settings.anthropic_base_url,
        "server_llm_configured": bool(settings.anthropic_auth_token),
        "server_defaults": {
            "base_url": settings.anthropic_base_url,
            "model": settings.model,
        },
    }


@app.post("/api/llm/test")
async def test_llm(request: Request, body: LLMOverride) -> dict[str, Any]:
    settings: Settings = request.app.state.settings
    llm = _resolve_llm(settings, body)
    started = time.perf_counter()
    try:
        result = await llm.text("你是连通性测试助手。", "只回复 OK", max_tokens=16)
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail=_redact(str(exc), llm.auth_token),
        ) from exc
    return {
        "ok": True,
        "model": llm.model,
        "base_url": llm.base_url,
        "latency_ms": round((time.perf_counter() - started) * 1000),
        "reply": result.text[:40],
        "usage": result.usage,
    }


@app.get("/api/samples")
async def samples(request: Request) -> dict[str, Any]:
    settings: Settings = request.app.state.settings
    folder = settings.data_dir / "jds"
    items = []
    if folder.exists():
        for path in sorted(folder.glob("*.md")):
            items.append(
                {
                    "name": path.stem,
                    "text": path.read_text(encoding="utf-8"),
                }
            )
    return {"samples": items}


@app.post("/api/runs/stream")
async def start_run(request: Request, body: StartRequest) -> StreamingResponse:
    settings: Settings = request.app.state.settings
    store: RunStore = request.app.state.store
    if not body.jd_text.strip() and not body.jd_url.strip():
        raise HTTPException(status_code=400, detail="请提供 JD 文本或 JD 链接")

    resume_text = (body.resume_text or "").strip()
    if not resume_text:
        raise HTTPException(
            status_code=400,
            detail="请先在页面中添加本机简历（加密保存在浏览器，不会写入服务器文件）。",
        )

    llm = _resolve_llm(settings, body.llm)
    run_id = uuid.uuid4().hex[:12]
    store.create(
        run_id,
        model=llm.model,
        jd_text=body.jd_text,
        jd_url=body.jd_url,
    )
    initial_state = {
        "run_id": run_id,
        "jd_text": body.jd_text,
        "jd_url": body.jd_url,
        "revision_count": 0,
        "usage": {"input_tokens": 0, "output_tokens": 0},
    }

    async def generator() -> AsyncIterator[str]:
        yield sse(
            "run_started",
            {"run_id": run_id, "model": llm.model},
        )
        # TODO read deeper
        async for event in stream_graph(request, run_id, initial_state, llm, resume_text):
            yield event

    return StreamingResponse(
        generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.post("/api/runs/{run_id}/approve")
async def approve_run(
    request: Request, run_id: str, body: ApprovalRequest
) -> StreamingResponse:
    store: RunStore = request.app.state.store
    run = store.get(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="run not found")
    if run["status"] != "awaiting_approval":
        raise HTTPException(
            status_code=409,
            detail=f"run is {run['status']}, not awaiting approval",
        )

    settings: Settings = request.app.state.settings
    llm = _resolve_llm(settings, body.llm)
    store.update(run_id, status="running", error="")
    resume_value = {"decision": body.decision, "notes": body.notes}

        # TODO read deeper
    async def generator() -> AsyncIterator[str]:
        yield sse(
            "run_resumed",
            {"run_id": run_id, "decision": body.decision},
        )
        async for event in stream_graph(
            request, run_id, Command(resume=resume_value), llm
        ):
            yield event

    return StreamingResponse(
        generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/api/runs/{run_id}")
async def get_run(request: Request, run_id: str) -> dict[str, Any]:
    store: RunStore = request.app.state.store
    run = store.get(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="run not found")
    return run


@app.get("/api/runs")
async def list_runs(request: Request, limit: int = 20) -> dict[str, Any]:
    store: RunStore = request.app.state.store
    return {"runs": store.list(limit=min(max(limit, 1), 100))}
