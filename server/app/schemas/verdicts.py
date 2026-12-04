"""Schemas for verdict history and admin dashboard statistics."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict


class VerdictItem(BaseModel):
    """Single verdict history row."""

    model_config = ConfigDict(from_attributes=True)

    verdict_id: str
    url_id: str
    raw_url: str
    normalized_url: str
    domain: str
    user_id: str
    verdict: Literal["safe", "phishing"]
    source: Literal["allow_list", "block_list", "cache", "ml_model"]
    confidence: float
    reasons: list[str]
    model_version: str | None = None
    checked_at: datetime


class VerdictListResponse(BaseModel):
    """Paginated verdict history payload."""

    items: list[VerdictItem]
    total: int
    limit: int
    offset: int


class TopFlaggedDomain(BaseModel):
    """Aggregated phishing hit summary for a flagged domain."""

    domain: str
    count: int
    last_seen: datetime


class VerdictStatsResponse(BaseModel):
    """Summary KPIs and top flagged domains for the Admin Console dashboard."""

    total_checks: int
    phishing_blocked: int
    safe_checks: int
    open_reports: int
    top_flagged_domains: list[TopFlaggedDomain]
