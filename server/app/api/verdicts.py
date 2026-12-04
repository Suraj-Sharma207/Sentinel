"""Admin endpoints for verdict history and aggregated dashboard statistics."""

from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, Query
from sqlalchemy import case, desc, func, or_, select
from sqlalchemy.orm import Session

from app.api.deps import require_admin_key
from app.db.models import ListEntryRecord, ReportRecord, VerdictRecord
from app.db.session import get_db
from app.schemas.verdicts import (
    TopFlaggedDomain,
    VerdictItem,
    VerdictListResponse,
    VerdictStatsResponse,
)

router = APIRouter(prefix="/api/verdicts", tags=["verdicts"])


def _coerce_datetime(value: datetime | str) -> datetime:
    if isinstance(value, str):
        parsed = datetime.fromisoformat(value)
        return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=timezone.utc)
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


@router.get("", response_model=VerdictListResponse)
def list_verdicts(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    all_rows: bool = Query(default=False, alias="all"),
    verdict: Literal["safe", "phishing"] | None = Query(default=None),
    source: Literal["allow_list", "block_list", "cache", "ml_model"] | None = Query(default=None),
    search: str | None = Query(default=None, max_length=255),
    q: str | None = Query(default=None, max_length=255),
    _role: str = Depends(require_admin_key),
    db: Session = Depends(get_db),
) -> VerdictListResponse:
    """Return paginated verdict history filtered by verdict, source, or URL/domain/user substring."""
    filters = []
    if verdict is not None:
        filters.append(VerdictRecord.verdict == verdict)
    if source is not None:
        filters.append(VerdictRecord.source == source)
    search_query = search if (search is not None and search.strip()) else q
    if search_query is not None and search_query.strip():
        term = f"%{search_query.strip()}%"
        filters.append(
            or_(
                VerdictRecord.normalized_url.ilike(term),
                VerdictRecord.domain.ilike(term),
                VerdictRecord.user_id.ilike(term),
            )
        )

    items_stmt = (
        select(
            VerdictRecord,
            func.count(VerdictRecord.verdict_id).over().label("total_count"),
        )
        .where(*filters)
        .order_by(VerdictRecord.checked_at.desc())
    )
    if not all_rows:
        items_stmt = items_stmt.limit(limit).offset(offset)

    result_rows = db.execute(items_stmt).all()
    if result_rows:
        rows = [row[0] for row in result_rows]
        total = int(result_rows[0][1] or 0)
    elif offset > 0 and not all_rows:
        total = int(db.scalar(select(func.count(VerdictRecord.verdict_id)).where(*filters)) or 0)
        rows = []
    else:
        rows = []
        total = 0

    return VerdictListResponse(
        items=[VerdictItem.model_validate(row) for row in rows],
        total=total,
        limit=total if all_rows else limit,
        offset=0 if all_rows else offset,
    )


@router.get("/stats", response_model=VerdictStatsResponse)
def get_verdict_stats(
    _role: str = Depends(require_admin_key),
    db: Session = Depends(get_db),
) -> VerdictStatsResponse:
    """Return KPI totals, open reports count, and top 10 flagged phishing domains."""
    kpi_row = db.execute(
        select(
            func.count(VerdictRecord.verdict_id).label("total_checks"),
            func.coalesce(
                func.sum(case((VerdictRecord.verdict == "phishing", 1), else_=0)), 0
            ).label("phishing_blocked"),
            func.coalesce(
                func.sum(case((VerdictRecord.verdict == "safe", 1), else_=0)), 0
            ).label("safe_checks"),
            select(func.count(ReportRecord.id))
            .where(ReportRecord.status == "open")
            .scalar_subquery()
            .label("open_reports"),
        )
    ).one()

    total_checks = int(kpi_row.total_checks or 0)
    phishing_blocked = int(kpi_row.phishing_blocked or 0)
    safe_checks = int(kpi_row.safe_checks or 0)
    open_reports = int(kpi_row.open_reports or 0)

    normalized_verdict_domain = func.lower(func.trim(VerdictRecord.domain))
    normalized_list_pattern = func.lower(func.trim(ListEntryRecord.pattern))
    allow_listed_domain = (
        select(ListEntryRecord.id)
        .where(
            ListEntryRecord.list_type == "allow",
            ListEntryRecord.match_type == "domain",
            normalized_verdict_domain == normalized_list_pattern,
        )
        .exists()
    )

    top_rows = db.execute(
        select(
            VerdictRecord.domain,
            func.count(VerdictRecord.verdict_id).label("hit_count"),
            func.max(VerdictRecord.checked_at).label("last_seen"),
        )
        .where(
            VerdictRecord.verdict == "phishing",
            ~allow_listed_domain,
        )
        .group_by(VerdictRecord.domain)
        .order_by(desc("hit_count"), desc("last_seen"))
        .limit(10)
    ).all()

    top_flagged = [
        TopFlaggedDomain(
            domain=row.domain,
            count=int(row.hit_count),
            last_seen=_coerce_datetime(row.last_seen),
        )
        for row in top_rows
    ]

    return VerdictStatsResponse(
        total_checks=total_checks,
        phishing_blocked=phishing_blocked,
        safe_checks=safe_checks,
        open_reports=open_reports,
        top_flagged_domains=top_flagged,
    )
