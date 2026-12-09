from pathlib import Path

from app.store import RunStore


def test_run_store_roundtrip(tmp_path: Path) -> None:
    store = RunStore(tmp_path / "runs.db")
    store.create("abc123", model="test-model", jd_text="JD body", jd_url="")

    run = store.get("abc123")
    assert run is not None
    assert run["status"] == "running"
    assert run["jd_text"] == "JD body"

    store.update(
        "abc123",
        status="completed",
        artifacts_json={"tailored_resume": "# 夏义豪"},
        usage_json={"input_tokens": 10, "output_tokens": 20},
    )
    updated = store.get("abc123")
    assert updated is not None
    assert updated["status"] == "completed"
    assert updated["artifacts"]["tailored_resume"] == "# 夏义豪"
    assert updated["usage"]["output_tokens"] == 20
    assert "artifacts_json" not in updated

    listed = store.list()
    assert len(listed) == 1
    assert listed[0]["id"] == "abc123"
