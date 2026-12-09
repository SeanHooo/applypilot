from __future__ import annotations

import inspect
import json
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import anthropic

from .config import Settings
from .safety import assert_safe_base_url


class LLMError(RuntimeError):
    pass


@dataclass
class LLMResult:
    text: str
    content: list[dict[str, Any]]
    stop_reason: str | None
    usage: dict[str, int]
    raw: Any = None


@dataclass
class ToolTrace:
    steps: list[dict[str, Any]] = field(default_factory=list)


@dataclass
class LLMCredentials:
    base_url: str
    auth_token: str
    model: str


def resolve_credentials(
    settings: Settings,
    *,
    base_url: str | None = None,
    auth_token: str | None = None,
    model: str | None = None,
) -> LLMCredentials:
    """Request values win; empty values fall back to the server .env."""
    return LLMCredentials(
        base_url=(base_url or settings.anthropic_base_url).strip().rstrip("/"),
        auth_token=(auth_token or settings.anthropic_auth_token).strip(),
        model=(model or settings.model).strip(),
    )


def add_usage(*usages: dict[str, int] | None) -> dict[str, int]:
    total = {"input_tokens": 0, "output_tokens": 0}
    for usage in usages:
        if not usage:
            continue
        total["input_tokens"] += int(usage.get("input_tokens") or 0)
        total["output_tokens"] += int(usage.get("output_tokens") or 0)
    return total


def _extract_json(text: str) -> Any | None:
    """Pull the first JSON object out of a model reply."""
    if not text:
        return None
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.strip("`")
        if cleaned.lower().startswith("json"):
            cleaned = cleaned[4:]
        cleaned = cleaned.strip()

    start = cleaned.find("{")
    if start == -1:
        return None
    try:
        value, _ = json.JSONDecoder().raw_decode(cleaned[start:])
        return value
    except json.JSONDecodeError:
        return None


class LLM:
    """Thin async wrapper around an Anthropic-compatible Messages endpoint."""

    def __init__(
        self,
        settings: Settings,
        credentials: LLMCredentials | None = None,
    ):
        self.settings = settings
        self.credentials = credentials or resolve_credentials(settings)
        self.base_url = self.credentials.base_url
        self.auth_token = self.credentials.auth_token
        self.model = self.credentials.model
        if not self.auth_token:
            raise LLMError(
                "缺少 API Key：请在前端「模型设置」中填写，或在 backend/.env 配置。"
            )
        if not self.model:
            raise LLMError("缺少模型名称。")
        try:
            assert_safe_base_url(
                self.base_url,
                allow_private=settings.allow_private_llm_hosts,
            )
        except ValueError as exc:
            raise LLMError(str(exc)) from exc

        base_kwargs = {
            "base_url": self.base_url,
            "timeout": settings.request_timeout,
            "max_retries": 2,
        }
        try:
            self.client = anthropic.AsyncAnthropic(
                auth_token=self.auth_token, **base_kwargs
            )
        except TypeError:
            # Older SDKs without auth_token: send the bearer header ourselves.
            self.client = anthropic.AsyncAnthropic(
                api_key="gateway",
                default_headers={"Authorization": f"Bearer {self.auth_token}"},
                **base_kwargs,
            )

    async def _create(
        self,
        system: str,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        tool_choice: dict[str, Any] | None = None,
        max_tokens: int | None = None,
    ) -> LLMResult:
        kwargs: dict[str, Any] = {
            "model": self.model,
            "system": system,
            "messages": messages,
            "max_tokens": max_tokens or self.settings.max_tokens,
            # anthropic>=2.18 no longer exposes temperature as a top-level
            # argument; pass it through the raw body so gateways still honor it.
            "extra_body": {"temperature": self.settings.temperature},
        }
        if self.settings.disable_thinking:
            # The pool model spends most of its latency on thinking blocks;
            # structured JSON tasks do not need them.
            kwargs["thinking"] = {"type": "disabled"}
        if tools:
            kwargs["tools"] = tools
        if tool_choice:
            kwargs["tool_choice"] = tool_choice

        message = await self.client.messages.create(**kwargs)
        blocks = [block.model_dump() for block in message.content]
        text = "".join(
            block.get("text", "")
            for block in blocks
            if block.get("type") == "text"
        ).strip()
        usage = {
            "input_tokens": int(getattr(message.usage, "input_tokens", 0) or 0),
            "output_tokens": int(getattr(message.usage, "output_tokens", 0) or 0),
        }
        return LLMResult(
            text=text,
            content=blocks,
            stop_reason=getattr(message, "stop_reason", None),
            usage=usage,
            raw=message,
        )

    async def text(
        self,
        system: str,
        prompt: str,
        *,
        max_tokens: int | None = None,
    ) -> LLMResult:
        return await self._create(
            system,
            [{"role": "user", "content": prompt}],
            max_tokens=max_tokens,
        )

    async def json(
        self,
        system: str,
        prompt: str,
        *,
        max_tokens: int | None = None,
    ) -> tuple[Any, dict[str, int]]:
        """Ask for JSON, parse it, and retry on truncation or malformed output."""
        requested = max_tokens or self.settings.max_tokens
        result = await self.text(system, prompt, max_tokens=requested)
        usages = [result.usage]
        parsed = _extract_json(result.text)
        if parsed is not None:
            return parsed, result.usage

        # Truncated JSON is the common failure: ask again with more room and
        # an explicit brevity instruction.
        if result.stop_reason == "max_tokens":
            bigger = min(requested * 2, 8000)
            shortened = (
                f"{prompt}\n\n"
                "上一次输出因为长度被截断。请压缩内容：数组最多 5 条，"
                "每条说明不超过 30 字，只输出完整、可解析的 JSON。"
            )
            retry = await self.text(system, shortened, max_tokens=bigger)
            usages.append(retry.usage)
            parsed = _extract_json(retry.text)
            if parsed is not None:
                return parsed, add_usage(*usages)
            result = retry

        repair = (
            f"{prompt}\n\n"
            "你上一条回复不是可解析的 JSON。请只输出一个 JSON 对象，"
            "不要 Markdown 代码块、不要解释、不要前后缀。"
        )
        second = await self.text(system, repair, max_tokens=requested)
        usages.append(second.usage)
        parsed = _extract_json(second.text)
        if parsed is None:
            raise LLMError(
                "模型没有返回有效 JSON（stop_reason="
                f"{result.stop_reason}）。原始回复开头："
                + (second.text[:300] or "<empty>")
            )
        return parsed, add_usage(*usages)

    async def tool_loop(
        self,
        system: str,
        prompt: str,
        tools: list[dict[str, Any]],
        handlers: dict[str, Callable[..., Any]],
        *,
        max_steps: int = 4,
    ) -> tuple[str, list[dict[str, Any]], dict[str, int]]:
        """Native tool_use loop; kept for research steps and demos."""
        messages: list[dict[str, Any]] = [{"role": "user", "content": prompt}]
        trace: list[dict[str, Any]] = []
        usage = {"input_tokens": 0, "output_tokens": 0}
        last_text = ""

        for _ in range(max_steps):
            result = await self._create(system, messages, tools=tools)
            usage = add_usage(usage, result.usage)
            last_text = result.text
            tool_calls = [b for b in result.content if b.get("type") == "tool_use"]
            if result.stop_reason != "tool_use" or not tool_calls:
                return last_text, trace, usage

            messages.append({"role": "assistant", "content": result.raw.content})
            tool_results = []
            for call in tool_calls:
                handler = handlers.get(call["name"])
                if handler is None:
                    output = f"ERROR: unknown tool {call['name']}"
                else:
                    try:
                        output = handler(call.get("input") or {})
                        if inspect.isawaitable(output):
                            output = await output
                    except Exception as exc:  # noqa: BLE001 - surface tool errors to the model
                        output = f"ERROR: {exc}"
                trace.append(
                    {
                        "tool": call["name"],
                        "input": call.get("input"),
                        "output": str(output)[:800],
                    }
                )
                tool_results.append(
                    {
                        "type": "tool_result",
                        "tool_use_id": call["id"],
                        "content": str(output),
                    }
                )
            messages.append({"role": "user", "content": tool_results})

        return last_text, trace, usage
