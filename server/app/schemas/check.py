"""Schemas for /health and /api/check endpoints."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class HealthResponse(BaseModel):
    """Service readiness and loaded model status."""

    status: Literal["ok", "degraded"]
    model_loaded: bool
    model_version: str | None = None
    db_connected: bool = False


class CheckRequest(BaseModel):
    """Incoming URL check payload from the browser extension or API client."""

    url: str = Field(..., min_length=1, max_length=2048, description="URL to evaluate.")
    user_id: str = Field(
        default="anonymous",
        min_length=1,
        max_length=128,
        description="Staff identifier from extension configuration.",
    )


class CheckResponse(BaseModel):
    """Verdict returned by POST /api/check."""

    verdict_id: str
    url: str
    normalized_url: str
    domain: str
    verdict: Literal["safe", "phishing"]
    source: Literal["allow_list", "block_list", "ml_model", "cache"]
    confidence: float | None = Field(default=None, ge=0.0, le=1.0)
    reasons: list[str] = Field(..., min_length=2)
    model_version: str | None = None
    checked_at: datetime


class PolicyRuleResponse(BaseModel):
    """Lightweight Allow/Block override rule returned for extension policy sync."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    list_type: Literal["allow", "block"]
    match_type: Literal["domain", "url"]
    pattern: str


class PolicySnapshotResponse(BaseModel):
    """Active organization override policy rules and loaded model version."""

    model_version: str | None = None
    rules: list[PolicyRuleResponse]
