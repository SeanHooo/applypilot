from pathlib import Path

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime configuration.

    The LLM endpoint is any Anthropic-compatible gateway. For the local
    subscription pool, ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN are already
    present in the shell; the app never writes them to disk.
    """

    anthropic_base_url: str = "https://api.khala.online"
    anthropic_auth_token: str = ""

    model: str = Field(
        default="deepseek-v4.1-flash",
        validation_alias=AliasChoices("APPLYPILOT_MODEL", "MODEL"),
    )
    max_tokens: int = 4096
    temperature: float = 0.2
    request_timeout: float = 120.0
    disable_thinking: bool = Field(
        default=True,
        validation_alias=AliasChoices("APPLYPILOT_DISABLE_THINKING", "DISABLE_THINKING"),
    )
    auto_revise: bool = Field(
        default=False,
        validation_alias=AliasChoices("APPLYPILOT_AUTO_REVISE", "AUTO_REVISE"),
    )
    allow_private_llm_hosts: bool = Field(
        default=False,
        validation_alias=AliasChoices(
            "APPLYPILOT_ALLOW_PRIVATE_LLM_HOSTS", "ALLOW_PRIVATE_LLM_HOSTS"
        ),
    )

    data_dir: Path = Path("data")
    resume_path: Path = Field(
        default=Path("data/resume.md"),
        validation_alias=AliasChoices("APPLYPILOT_RESUME_PATH", "RESUME_PATH"),
    )
    db_path: Path = Field(
        default=Path("data/applypilot.db"),
        validation_alias=AliasChoices("APPLYPILOT_DB_PATH", "DB_PATH"),
    )
    checkpoint_path: Path = Field(
        default=Path("data/checkpoints.db"),
        validation_alias=AliasChoices("APPLYPILOT_CHECKPOINT_PATH", "CHECKPOINT_PATH"),
    )

    frontend_origin: str = "http://localhost:3000"

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    def ensure_dirs(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.checkpoint_path.parent.mkdir(parents=True, exist_ok=True)
