"""Schemas for Allow/Block list management endpoints."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class ListEntryCreate(BaseModel):
    """Payload to add a domain or exact normalized URL to the allow or block list."""

    list_type: Literal["allow", "block"]
    match_type: Literal["domain", "url"]
    pattern: str = Field(..., min_length=1, max_length=2048)
    note: str = Field(default="", max_length=500)
    created_by: str = Field(default="admin", min_length=1, max_length=128)


class ListEntryResponse(BaseModel):
    """Serialized Allow/Block list rule."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    list_type: Literal["allow", "block"]
    match_type: Literal["domain", "url"]
    pattern: str
    note: str
    created_by: str
    created_at: datetime
    already_covered: bool = False
    replaced_rule_type: Literal["allow", "block"] | None = None
