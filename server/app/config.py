"""Application settings loaded from environment variables."""

from functools import lru_cache
from pathlib import Path

from pydantic import Field, computed_field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

PROJECT_ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    """Typed application configuration with zero hardcoded production secrets."""

    model_config = SettingsConfigDict(
        env_file=str(PROJECT_ROOT / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = Field(default="Sentinel")
    app_env: str = Field(default="development")
    log_level: str = Field(default="INFO")

    # API Keys: configure strong random keys in .env; empty/whitespace keys are rejected.
    extension_api_key: str = Field(default="dev-extension-key-change-me")
    admin_api_key: str = Field(default="dev-admin-key-change-me")

    # Database URL (supports Neon DB SSL strings and local Docker Postgres)
    database_url: str = Field(
        default="postgresql+psycopg2://postgres:postgres@localhost:5432/sentinel"
    )

    @field_validator("extension_api_key", "admin_api_key")
    @classmethod
    def _reject_blank_api_key(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("API key must not be empty or whitespace.")
        return cleaned

    # Model paths (relative paths resolve against project root)
    model_path: str = Field(default="models/phishing_model.joblib")
    model_metrics_path: str = Field(default="models/phishing_model_metrics.json")
    phishing_threshold: float = Field(default=0.50, ge=0.05, le=0.95)

    # Rate limiting & caching
    rate_limit_requests: int = Field(default=60, ge=1)
    rate_limit_window_seconds: int = Field(default=60, ge=1)
    rate_limit_lan_multiplier: int = Field(default=50, ge=1)
    cache_ttl_hours: float = Field(default=24.0, ge=0.0)
    cache_ttl_seconds: int | None = Field(default=None, ge=0)

    cors_origins: str = Field(
        default="http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000"
    )

    @computed_field
    @property
    def effective_cache_ttl_seconds(self) -> int:
        """Return cache TTL in seconds, preferring explicit cache_ttl_seconds if provided."""
        if self.cache_ttl_seconds is not None:
            return self.cache_ttl_seconds
        return int(self.cache_ttl_hours * 3600)

    @computed_field
    @property
    def sqlalchemy_database_url(self) -> str:
        """Normalize postgres:// or postgresql:// URLs (e.g. Neon DB) for SQLAlchemy + psycopg2."""
        url = self.database_url.strip()
        if url.startswith("postgres://"):
            return "postgresql+psycopg2://" + url[len("postgres://") :]
        if url.startswith("postgresql://"):
            return "postgresql+psycopg2://" + url[len("postgresql://") :]
        return url

    @computed_field
    @property
    def resolved_model_path(self) -> Path:
        path = Path(self.model_path)
        return path if path.is_absolute() else PROJECT_ROOT / path

    @computed_field
    @property
    def resolved_metrics_path(self) -> Path:
        path = Path(self.model_metrics_path)
        return path if path.is_absolute() else PROJECT_ROOT / path

    @computed_field
    @property
    def cors_origin_list(self) -> list[str]:
        return [
            origin.strip()
            for origin in self.cors_origins.split(",")
            if origin.strip() and origin.strip() != "*"
        ]


@lru_cache
def get_settings() -> Settings:
    """Return cached application settings instance."""
    return Settings()
