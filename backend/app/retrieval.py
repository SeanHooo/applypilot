from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

LATIN_TOKEN = re.compile(r"[A-Za-z][A-Za-z0-9+#./-]{1,}")
CJK_RUN = re.compile(r"[一-鿿]{2,}")


@dataclass
class Chunk:
    id: str
    section: str
    text: str
    score: float = 0.0

    def as_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "section": self.section,
            "text": self.text,
            "score": round(self.score, 2),
        }


def _tokens(text: str) -> set[str]:
    lowered = text.lower()
    tokens = {m.group(0) for m in LATIN_TOKEN.finditer(lowered)}
    for run in CJK_RUN.findall(lowered):
        tokens.add(run)
        if len(run) > 2:
            tokens.update(run[i : i + 2] for i in range(len(run) - 1))
            tokens.update(run[i : i + 3] for i in range(len(run) - 2))
    return tokens


def split_resume(markdown: str) -> list[Chunk]:
    """Turn a Markdown resume into small, citable evidence chunks."""
    chunks: list[Chunk] = []
    section = "概览"
    lines = [line.rstrip() for line in markdown.splitlines()]

    for raw in lines:
        line = raw.strip()
        if not line or line == "---":
            continue
        if line.startswith("#"):
            section = line.lstrip("#").strip() or section
            text = section
        elif line.startswith(("* ", "- ")):
            text = line[2:].strip()
        elif line.startswith(("**", "*", "`")):
            text = line.strip("*`").strip()
        else:
            text = line

        # Keep only content with enough signal to cite.
        if len(text) < 8:
            continue
        chunks.append(Chunk(id=f"E{len(chunks) + 1:02d}", section=section, text=text))

    return chunks


def keyword_list(analysis: dict[str, Any]) -> list[str]:
    values: list[str] = []
    for key in ("must_have", "nice_to_have", "keywords", "responsibilities"):
        items = analysis.get(key) or []
        if isinstance(items, str):
            items = [items]
        for item in items:
            if not isinstance(item, str):
                continue
            item = item.strip()
            if 1 < len(item) <= 40:
                values.append(item)
    seen: set[str] = set()
    result = []
    for value in values:
        key = value.lower()
        if key not in seen:
            seen.add(key)
            result.append(value)
    return result


def retrieve(
    resume_markdown: str,
    keywords: Iterable[str],
    *,
    top_k: int = 10,
) -> list[Chunk]:
    chunks = split_resume(resume_markdown)
    keyword_tokens: set[str] = set()
    keyword_phrases = [k.lower() for k in keywords if len(k.strip()) >= 2]
    for phrase in keyword_phrases:
        keyword_tokens |= _tokens(phrase)

    for chunk in chunks:
        haystack = chunk.text.lower()
        chunk_tokens = _tokens(chunk.text)
        direct = sum(3.0 for phrase in keyword_phrases if phrase in haystack)
        overlap = len(keyword_tokens & chunk_tokens) * 1.0
        # Prefer project/experience evidence over the header line.
        section_bonus = 0.5 if chunk.section not in {"概览", "夏义豪"} else 0.0
        chunk.score = direct + overlap + section_bonus

    ranked = sorted(chunks, key=lambda c: (-c.score, c.id))
    return ranked[:top_k]


def format_evidence(chunks: list[Chunk]) -> str:
    if not chunks:
        return "（没有检索到可用素材）"
    return "\n".join(
        f"[{chunk.id}] {chunk.section} | {chunk.text}" for chunk in chunks
    )


def evidence_map(chunks: list[Chunk]) -> dict[str, Chunk]:
    return {chunk.id: chunk for chunk in chunks}
