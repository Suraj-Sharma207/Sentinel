"""Admin endpoints for managing Allow and Block override lists."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import require_admin_key
from app.db.models import ListEntryRecord
from app.db.session import get_db
from app.schemas.lists import ListEntryCreate, ListEntryResponse
from app.services.url_normalizer import InvalidURLError
from app.services.verdict_service import (
    clear_list_cache,
    find_covering_domain_rule,
    invalidate_url_cache,
    normalize_list_pattern,
)

router = APIRouter(prefix="/api/lists", tags=["lists"])


@router.get("", response_model=list[ListEntryResponse])
def list_entries(
    list_type: Literal["allow", "block"] | None = Query(default=None),
    _role: str = Depends(require_admin_key),
    db: Session = Depends(get_db),
) -> list[ListEntryRecord]:
    """List Allow/Block entries, optionally filtered by list_type."""
    stmt = select(ListEntryRecord).order_by(
        ListEntryRecord.created_at.desc(),
        ListEntryRecord.id.desc(),
    )
    if list_type is not None:
        stmt = stmt.where(ListEntryRecord.list_type == list_type)
    return list(db.scalars(stmt))


@router.post("", response_model=ListEntryResponse, status_code=status.HTTP_201_CREATED)
def create_list_entry(
    payload: ListEntryCreate,
    response: Response,
    _role: str = Depends(require_admin_key),
    db: Session = Depends(get_db),
) -> ListEntryResponse:
    """Add a domain or normalized URL override, replacing opposite-list conflicts and avoiding redundant URL rules."""
    try:
        normalized_pattern = normalize_list_pattern(payload.match_type, payload.pattern)
    except (InvalidURLError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc

    existing = db.scalar(
        select(ListEntryRecord).where(
            ListEntryRecord.match_type == payload.match_type,
            func.lower(func.trim(ListEntryRecord.pattern)) == normalized_pattern.lower(),
        )
    )
    replaced_rule_type: Literal["allow", "block"] | None = None
    if existing is not None:
        if existing.list_type == payload.list_type:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Pattern '{normalized_pattern}' already exists in the {existing.list_type} list.",
            )
        # Replace conflicting opposite-list rule on the exact same target in the same transaction.
        replaced_rule_type = existing.list_type  # type: ignore[assignment]
        existing_match_type, existing_pattern = existing.match_type, existing.pattern
        db.delete(existing)
        db.flush()
        invalidate_url_cache(db, match_type=existing_match_type, pattern=existing_pattern)

    # Prevent redundant URL-scoped rule when a Domain rule of the same list_type already covers it.
    if payload.match_type == "url" and replaced_rule_type is None:
        best_cover = find_covering_domain_rule(
            db,
            list_type=payload.list_type,
            normalized_url=normalized_pattern,
        )
        if best_cover is not None:
            response.status_code = status.HTTP_200_OK
            return ListEntryResponse.model_validate(best_cover).model_copy(
                update={"already_covered": True}
            )

    entry = ListEntryRecord(
        list_type=payload.list_type,
        match_type=payload.match_type,
        pattern=normalized_pattern,
        note=payload.note.strip(),
        created_by=payload.created_by.strip(),
    )
    db.add(entry)
    try:
        invalidate_url_cache(db, match_type=entry.match_type, pattern=entry.pattern)
        db.commit()
        clear_list_cache()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Pattern '{normalized_pattern}' already exists.",
        ) from exc

    db.refresh(entry)
    return ListEntryResponse.model_validate(entry).model_copy(
        update={"replaced_rule_type": replaced_rule_type}
    )


@router.delete("/{list_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_list_entry(
    list_id: UUID,
    _role: str = Depends(require_admin_key),
    db: Session = Depends(get_db),
) -> Response:
    """Remove an Allow/Block entry by ID and invalidate matching cached verdicts."""
    entry = db.get(ListEntryRecord, str(list_id))
    if entry is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="List entry not found.",
        )

    match_type, pattern = entry.match_type, entry.pattern
    db.delete(entry)
    invalidate_url_cache(db, match_type=match_type, pattern=pattern)
    db.commit()
    clear_list_cache()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
