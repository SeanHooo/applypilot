from __future__ import annotations

import json
import sqlite3
import threading
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

ALLOWED_FIELDS = {
    "status",
    "model",
    "jd_text",
    "jd_url",
    "approval_json",
    "artifacts_json",
    "usage_json",
    "error",
}


def _now() -> str:
    return datetime.now(UTC).isoformat()


class RunStore:
    def __init__(self, path: Path):
        self.path = path
        self._lock = threading.Lock()
        self._init()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        return conn

    def _init(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS runs (
                    id TEXT PRIMARY KEY,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    status TEXT NOT NULL,
                    model TEXT NOT NULL,
                    jd_url TEXT DEFAULT '',
                    jd_text TEXT DEFAULT '',
                    approval_json TEXT,
                    artifacts_json TEXT,
                    usage_json TEXT,
                    error TEXT
                )
                """
            )

    def create(
        self,
        run_id: str,
        *,
        model: str,
        jd_text: str = "",
        jd_url: str = "",
    ) -> dict[str, Any]:
        now = _now()
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO runs (id, created_at, updated_at, status, model, jd_url, jd_text)
                VALUES (?, ?, ?, 'running', ?, ?, ?)
                """,
                (run_id, now, now, model, jd_url, jd_text[:4000]),
            )
        return self.get(run_id) or {}

    def update(self, run_id: str, **fields: Any) -> None:
        data = {k: v for k, v in fields.items() if k in ALLOWED_FIELDS}
        if not data:
            return
        for key in ("approval_json", "artifacts_json", "usage_json"):
            if key in data and not isinstance(data[key], str):
                data[key] = json.dumps(data[key], ensure_ascii=False)
        data["updated_at"] = _now()
        columns = ", ".join(f"{key} = ?" for key in data)
        values = list(data.values()) + [run_id]
        with self._lock, self._connect() as conn:
            conn.execute(f"UPDATE runs SET {columns} WHERE id = ?", values)

    def get(self, run_id: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM runs WHERE id = ?", (run_id,)).fetchone()
        return self._decode(row) if row else None

    def list(self, limit: int = 20) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM runs ORDER BY created_at DESC LIMIT ?", (limit,)
            ).fetchall()
        return [self._decode(row) for row in rows]

    @staticmethod
    def _decode(row: sqlite3.Row) -> dict[str, Any]:
        item = dict(row)
        for key in ("approval_json", "artifacts_json", "usage_json"):
            raw = item.get(key)
            if raw:
                try:
                    item[key.replace("_json", "")] = json.loads(raw)
                except json.JSONDecodeError:
                    item[key.replace("_json", "")] = None
            item.pop(key, None)
        return item
