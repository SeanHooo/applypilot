from app.llm import _extract_json


def test_extract_plain_json() -> None:
    assert _extract_json('{"ok": true, "n": 1}') == {"ok": True, "n": 1}


def test_extract_fenced_json() -> None:
    raw = '```json\n{"bullets": ["a", "b"]}\n```'
    assert _extract_json(raw) == {"bullets": ["a", "b"]}


def test_extract_json_with_preamble() -> None:
    raw = '好的，结果如下：\n{"score": 88}\n希望有帮助。'
    assert _extract_json(raw) == {"score": 88}


def test_truncated_json_returns_none() -> None:
    assert _extract_json('{"matched": [{"requirement": "TypeScript"') is None
