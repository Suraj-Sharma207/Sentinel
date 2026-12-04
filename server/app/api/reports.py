"""Staff false-positive submission and admin resolution endpoints."""

from datetime import datetime, timezone
from typing import Literal
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.api.deps import require_admin_key, require_staff_or_admin_key
from app.db.models import ListEntryRecord, ReportRecord, VerdictRecord
from app.db.session import get_db
from app.schemas.reports import ReportCreate, ReportResolve, ReportResponse
from app.services.url_normalizer import InvalidURLError, parse_and_normalize_url
from app.services.verdict_service import (
    clear_list_cache,
    find_covering_domain_rule,
    invalidate_url_cache,
    normalize_list_pattern,
)

router = APIRouter(prefix="/api/reports", tags=["reports"])


@router.post("", response_model=ReportResponse, status_code=status.HTTP_201_CREATED)
def submit_report(
    payload: ReportCreate,
    _role: str = Depends(require_staff_or_admin_key),
    db: Session = Depends(get_db),
) -> ReportRecord:
    """Submit a staff false-positive report from the warning page."""
    try:
        canonical_url = parse_and_normalize_url(payload.normalized_url).normalized_url
    except InvalidURLError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc

    verdict_id_str: str | None = None
    if payload.verdict_id is not None:
        existing_verdict = db.get(VerdictRecord, str(payload.verdict_id))
        if existing_verdict is not None:
            verdict_id_str = existing_verdict.verdict_id

    report = ReportRecord(
        verdict_id=verdict_id_str,
        normalized_url=canonical_url,
        reported_by=payload.reported_by.strip() or "anonymous",
        reason=payload.reason.strip(),
        status="open",
    )
    db.add(report)
    db.commit()
    db.refresh(report)
    return report


def _extract_domain(normalized_url: str) -> str:
    try:
        return (urlsplit(normalized_url).hostname or "").lower()
    except ValueError:
        return ""


def _enrich_report(
    report: ReportRecord,
    linked_verdict: VerdictRecord | None,
    *,
    admin_note: str | None = None,
) -> ReportResponse:
    domain = (
        linked_verdict.domain
        if linked_verdict is not None
        else _extract_domain(report.normalized_url)
    )
    return ReportResponse(
        id=report.id,
        verdict_id=linked_verdict.verdict_id if linked_verdict is not None else report.verdict_id,
        normalized_url=report.normalized_url,
        domain=domain or None,
        reported_by=report.reported_by,
        reason=report.reason,
        status=report.status,
        created_at=report.created_at,
        resolved_at=report.resolved_at,
        admin_note=admin_note,
        verdict=linked_verdict.verdict if linked_verdict is not None else None,  # type: ignore[arg-type]
        source=linked_verdict.source if linked_verdict is not None else None,  # type: ignore[arg-type]
        confidence=linked_verdict.confidence if linked_verdict is not None else None,
        reasons=list(linked_verdict.reasons) if linked_verdict is not None else None,
        model_version=linked_verdict.model_version if linked_verdict is not None else None,
        checked_at=linked_verdict.checked_at if linked_verdict is not None else None,
    )


@router.get("", response_model=list[ReportResponse])
def list_reports(
    response: Response,
    status_filter: Literal["open", "resolved", "dismissed"] | None = Query(
        default=None, alias="status"
    ),
    q: str | None = Query(default=None, max_length=255),
    limit: int | None = Query(default=None, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    _role: str = Depends(require_admin_key),
    db: Session = Depends(get_db),
) -> list[ReportResponse]:
    """List false-positive reports newest first, enriched with original verdict detection context."""
    filters = []
    if status_filter is not None:
        filters.append(ReportRecord.status == status_filter)
    if q is not None and q.strip():
        term = f"%{q.strip()}%"
        filters.append(
            or_(
                ReportRecord.reported_by.ilike(term),
                ReportRecord.normalized_url.ilike(term),
                ReportRecord.reason.ilike(term),
            )
        )

    stmt = (
        select(
            ReportRecord,
            VerdictRecord,
            func.count(ReportRecord.id).over().label("total_count"),
        )
        .outerjoin(VerdictRecord, ReportRecord.verdict_id == VerdictRecord.verdict_id)
        .where(*filters)
        .order_by(ReportRecord.created_at.desc(), ReportRecord.id.desc())
    )
    if limit is not None:
        stmt = stmt.limit(limit).offset(offset)

    result_rows = db.execute(stmt).all()
    if result_rows:
        total = int(result_rows[0][2] or 0)
    elif offset > 0 and limit is not None:
        total = int(db.scalar(select(func.count(ReportRecord.id)).where(*filters)) or 0)
    else:
        total = 0
    response.headers["X-Total-Count"] = str(total)

    if not result_rows:
        return []

    report_pairs: list[tuple[ReportRecord, VerdictRecord | None]] = [
        (row[0], row[1]) for row in result_rows
    ]

    missing_urls = {
        report.normalized_url for report, linked in report_pairs if linked is None
    }
    verdicts_by_url: dict[str, VerdictRecord] = {}
    if missing_urls:
        for row in db.scalars(
            select(VerdictRecord)
            .where(VerdictRecord.normalized_url.in_(missing_urls))
            .order_by(VerdictRecord.checked_at.desc())
        ):
            verdicts_by_url.setdefault(row.normalized_url, row)

    allow_url_notes: dict[str, str] = {}
    allow_domain_notes: dict[str, str] = {}
    if any(report.status == "resolved" for report, _ in report_pairs):
        for entry in db.scalars(
            select(ListEntryRecord).where(ListEntryRecord.list_type == "allow")
        ):
            if entry.note:
                if entry.match_type == "url":
                    allow_url_notes[entry.pattern] = entry.note
                elif entry.match_type == "domain":
                    allow_domain_notes[entry.pattern] = entry.note

    enriched: list[ReportResponse] = []
    for report, direct_verdict in report_pairs:
        linked = direct_verdict or verdicts_by_url.get(report.normalized_url)
        note: str | None = None
        if report.status == "resolved":
            domain = linked.domain if linked is not None else _extract_domain(report.normalized_url)
            note = allow_url_notes.get(report.normalized_url) or allow_domain_notes.get(domain)
        enriched.append(_enrich_report(report, linked, admin_note=note))
    return enriched


@router.patch("/{report_id}", response_model=ReportResponse)
def resolve_report(
    report_id: UUID,
    payload: ReportResolve,
    _role: str = Depends(require_admin_key),
    db: Session = Depends(get_db),
) -> ReportRecord:
    """Resolve or dismiss a staff false-positive report, optionally allow-listing the domain or URL."""
    report = db.get(ReportRecord, str(report_id))
    if report is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Report not found.",
        )

    now = datetime.now(timezone.utc)
    report.status = payload.status
    report.resolved_at = now

    if payload.add_to_allow_list:
        match_type = payload.match_type
        pattern = normalize_list_pattern(match_type, report.normalized_url)
        note = payload.note.strip() or f"Approved from false-positive report by {report.reported_by}"
        existing_entry = db.scalar(
            select(ListEntryRecord).where(
                ListEntryRecord.match_type == match_type,
                func.lower(func.trim(ListEntryRecord.pattern)) == pattern.lower(),
            )
        )
        if existing_entry is not None:
            if existing_entry.list_type != "allow":
                existing_entry.list_type = "allow"
                existing_entry.created_at = now
                existing_entry.note = note
                existing_entry.created_by = payload.resolved_by.strip()
        else:
            already_covered = (
                match_type == "url"
                and find_covering_domain_rule(
                    db, list_type="allow", normalized_url=pattern
                )
                is not None
            )
            if not already_covered:
                db.add(
                    ListEntryRecord(
                        list_type="allow",
                        match_type=match_type,
                        pattern=pattern,
                        note=note,
                        created_by=payload.resolved_by.strip(),
                    )
                )
        invalidate_url_cache(db, match_type=match_type, pattern=pattern)

    db.commit()
    if payload.add_to_allow_list:
        clear_list_cache()
    db.refresh(report)
    return report
