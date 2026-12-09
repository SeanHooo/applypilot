import pytest

from app.config import Settings
from app.llm import LLM, LLMCredentials, LLMError, resolve_credentials


def _settings(**overrides) -> Settings:
    base = {
        "anthropic_base_url": "https://api.example.com",
        "anthropic_auth_token": "server-token",
        "model": "server-model",
    }
    base.update(overrides)
    return Settings(**base)


def test_request_credentials_override_server() -> None:
    settings = _settings()
    creds = resolve_credentials(
        settings,
        base_url="https://gateway.example.com",
        auth_token="user-token",
        model="user-model",
    )
    assert creds == LLMCredentials(
        base_url="https://gateway.example.com",
        auth_token="user-token",
        model="user-model",
    )


def test_empty_request_values_fall_back_to_server() -> None:
    settings = _settings()
    creds = resolve_credentials(settings, base_url="", auth_token="", model="")
    assert creds.auth_token == "server-token"
    assert creds.base_url == "https://api.example.com"
    assert creds.model == "server-model"


def test_missing_token_raises_clear_error() -> None:
    settings = _settings(anthropic_auth_token="")
    with pytest.raises(LLMError, match="API Key"):
        LLM(settings)


def test_private_base_url_requires_explicit_opt_in() -> None:
    settings = _settings(anthropic_auth_token="x", allow_private_llm_hosts=False)
    with pytest.raises(LLMError):
        LLM(settings, LLMCredentials("http://127.0.0.1:9", "x", "m"))

    allowed = settings.model_copy(update={"allow_private_llm_hosts": True})
    llm = LLM(allowed, LLMCredentials("http://127.0.0.1:9", "x", "m"))
    assert llm.model == "m"
