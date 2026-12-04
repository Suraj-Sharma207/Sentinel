"""Schemas for staff false-positive report submission and admin resolution."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class ReportCreate(BaseModel):
    """False-positive report submitted by staff from the extension warning page."""

    verdict_id: UUID | None = None
    normalized_url: str = Field(..., min_length=1, max_length=2048)
    reported_by: str = Field(default="anonymous", min_length=1, max_length=128)
    reason: str = Field(default="", max_length=1000)


class ReportResolve(BaseModel):
    """Admin decision on a staff false-positive report."""

    status: Literal["resolved", "dismissed"]
    add_to_allow_list: bool = False
    match_type: Literal["domain", "url"] = "url"
    note: str = Field(default="", max_length=500)
    resolved_by: str = Field(default="admin", min_length=1, max_length=128)


class ReportResponse(BaseModel):
    """Serialized false-positive report enriched with original detection context when available."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    verdict_id: str | None = None
    normalized_url: str
    domain: str | None = None
    reported_by: str
    reason: str
    status: Literal["open", "resolved", "dismissed"]
    created_at: datetime
    resolved_at: datetime | None = None
    admin_note: str | None = None
    verdict: Literal["safe", "phishing"] | None = None
    source: Literal["allow_list", "block_list", "cache", "ml_model"] | None = None
    confidence: float | None = None
    reasons: list[str] | None = None
    model_version: str | None = None
    checked_at: datetime | None = None
