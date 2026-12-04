"""Core URL verdict evaluation service: Allow List -> Block List -> Cache -> ML + SHAP."""

import threading
import time
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import HTTPException, status
from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

from app.config import Settings
from app.db.models import ListEntryRecord, URLRecord, VerdictRecord
from app.ml.predictor import PhishingPredictor
from app.schemas.check import CheckResponse
from app.services.url_normalizer import ParsedURL, parse_and_normalize_url

LIST_CACHE_TTL_SECONDS = 20.0


@dataclass(frozen=True, slots=True)
class CachedListEntry:
    """Detach-safe immutable snapshot of an Allow/Block list entry."""

    id: str
    list_type: str
    match_type: str
    pattern: str
    note: str


_list_cache_lock = threading.Lock()
_list_cache: dict[int, tuple[float, tuple[CachedListEntry, ...]]] = {}


def clear_list_cache() -> None:
    """Invalidate the in-process Allow/Block rule cache immediately."""
    with _list_cache_lock:
        _list_cache.clear()


def _get_cached_list_entries(db: Session) -> tuple[CachedListEntry, ...]:
    """Return active Allow/Block entries from a short-lived process cache (20s TTL)."""
    cache_key = id(db.get_bind())
    now = time.monotonic()
    with _list_cache_lock:
        cached = _list_cache.get(cache_key)
        if cached is not None and (now - cached[0]) < LIST_CACHE_TTL_SECONDS:
            return cached[1]

    rows = db.scalars(select(ListEntryRecord))
    entries = tuple(
        CachedListEntry(
            id=row.id,
            list_type=row.list_type,
            match_type=row.match_type,
            pattern=row.pattern,
            note=row.note,
        )
        for row in rows
    )
    with _list_cache_lock:
        _list_cache[cache_key] = (time.monotonic(), entries)
    return entries


def normalize_list_pattern(match_type: Literal["domain", "url"], raw_pattern: str) -> str:
    """Validate and canonicalize an allow/block list pattern."""
    cleaned = raw_pattern.strip()
    if not cleaned:
        raise ValueError("Pattern must not be empty.")

    if match_type == "url":
        return parse_and_normalize_url(cleaned).normalized_url

    # Domain pattern: accept bare domains ("Example.com") or URLs ("https://Example.com/login").
    if "://" in cleaned:
        return parse_and_normalize_url(cleaned).host

    candidate_host = cleaned.lstrip("*.").rstrip(".").lower()
    return parse_and_normalize_url(f"http://{candidate_host}").host


def find_covering_domain_rule(
    db: Session,
    *,
    list_type: Literal["allow", "block"],
    normalized_url: str,
) -> ListEntryRecord | None:
    """Return the most specific domain-scoped rule of list_type covering normalized_url, if any."""
    url_host = parse_and_normalize_url(normalized_url).host
    domain_rules = list(
        db.scalars(
            select(ListEntryRecord).where(
                ListEntryRecord.list_type == list_type,
                ListEntryRecord.match_type == "domain",
            )
        )
    )
    covering = [
        rule
        for rule in domain_rules
        if url_host == rule.pattern.strip().lower()
        or url_host.endswith(f".{rule.pattern.strip().lower()}")
    ]
    return max(covering, key=lambda item: len(item.pattern)) if covering else None


def invalidate_url_cache(
    db: Session,
    *,
    match_type: str,
    pattern: str,
) -> None:
    """Clear cached ML verdicts for URLs affected by an allow/block rule change."""
    if match_type == "url":
        condition = URLRecord.normalized_url == pattern
    else:
        condition = or_(
            URLRecord.domain == pattern,
            URLRecord.domain.endswith(f".{pattern}"),
        )

    db.execute(
        update(URLRecord)
        .where(condition)
        .values(
            cached_verdict=None,
            cached_confidence=None,
            cached_reasons=None,
            cached_at=None,
        )
    )


def _match_list_entries(
    entries: Sequence[CachedListEntry | ListEntryRecord],
    parsed: ParsedURL,
    *,
    list_type: Literal["allow", "block"],
) -> CachedListEntry | ListEntryRecord | None:
    """Return matching list entry (exact URL match takes priority over domain suffix match)."""
    url_matches = [
        entry
        for entry in entries
        if entry.list_type == list_type
        and entry.match_type == "url"
        and entry.pattern == parsed.normalized_url
    ]
    if url_matches:
        return url_matches[0]

    domain_matches = [
        entry
        for entry in entries
        if entry.list_type == list_type
        and entry.match_type == "domain"
        and (parsed.host == entry.pattern or parsed.host.endswith(f".{entry.pattern}"))
    ]
    if domain_matches:
        # Prefer the most specific (longest) matching domain pattern.
        return max(domain_matches, key=lambda item: len(item.pattern))
    return None


def _get_or_create_url_record(db: Session, parsed: ParsedURL) -> URLRecord:
    record = db.scalar(
        select(URLRecord).where(URLRecord.normalized_url == parsed.normalized_url)
    )
    if record is not None:
        return record

    record = URLRecord(
        normalized_url=parsed.normalized_url,
        domain=parsed.host,
        registrable_domain=parsed.registrable_domain,
    )
    db.add(record)
    db.flush()
    return record


def _is_cache_fresh(
    url_record: URLRecord,
    *,
    active_model_version: str | None,
    ttl_seconds: int,
    now: datetime,
) -> bool:
    if ttl_seconds <= 0 or url_record.cached_verdict is None or url_record.cached_at is None:
        return False
    if not url_record.cached_reasons or len(url_record.cached_reasons) < 2:
        return False
    if active_model_version and url_record.model_version != active_model_version:
        return False

    cached_at = url_record.cached_at
    if cached_at.tzinfo is None:
        cached_at = cached_at.replace(tzinfo=timezone.utc)
    return (now - cached_at) < timedelta(seconds=ttl_seconds)


def _override_reasons(
    entry: CachedListEntry | ListEntryRecord, parsed: ParsedURL
) -> list[str]:
    scope = (
        f"Exact URL '{parsed.normalized_url}'"
        if entry.match_type == "url"
        else f"Domain '{entry.pattern}'"
    )
    note_suffix = f" Admin note: {entry.note}." if entry.note else ""
    if entry.list_type == "allow":
        return [
            f"{scope} matched an active Allow List rule.{note_suffix}",
            "Allowed automatically based on organization policy.",
        ]
    return [
        f"{scope} matched an active Block List rule.{note_suffix}",
        "Blocked automatically before page load based on organization policy.",
    ]


def evaluate_url_verdict(
    db: Session,
    *,
    raw_url: str,
    user_id: str,
    settings: Settings,
    predictor: PhishingPredictor | None,
) -> CheckResponse:
    """Evaluate a URL using strict precedence: Allow List -> Block List -> Cache -> ML + SHAP."""
    parsed = parse_and_normalize_url(raw_url)
    now = datetime.now(timezone.utc)

    url_record = _get_or_create_url_record(db, parsed)
    list_entries = _get_cached_list_entries(db)

    active_version = predictor.version if predictor is not None else None
    model_version_out: str | None = None
    verdict: Literal["safe", "phishing"]
    source: Literal["allow_list", "block_list", "cache", "ml_model"]
    confidence: float
    reasons: list[str]

    # 1. Allow List (strict highest precedence — never blocked)
    allow_match = _match_list_entries(list_entries, parsed, list_type="allow")
    if allow_match is not None:
        verdict = "safe"
        source = "allow_list"
        confidence = 1.0
        reasons = _override_reasons(allow_match, parsed)
    else:
        # 2. Block List
        block_match = _match_list_entries(list_entries, parsed, list_type="block")
        if block_match is not None:
            verdict = "phishing"
            source = "block_list"
            confidence = 1.0
            reasons = _override_reasons(block_match, parsed)
        # 3. Verdict Cache (urls table)
        elif _is_cache_fresh(
            url_record,
            active_model_version=active_version,
            ttl_seconds=settings.effective_cache_ttl_seconds,
            now=now,
        ):
            verdict = url_record.cached_verdict  # type: ignore[assignment]
            source = "cache"
            confidence = float(url_record.cached_confidence or 1.0)
            reasons = list(url_record.cached_reasons or [])
            model_version_out = url_record.model_version
        # 4. ML Classifier + SHAP explanation
        else:
            if predictor is None:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="Phishing classifier model is not loaded. Run the training pipeline first.",
                )
            prediction = predictor.predict(parsed.original_url)
            verdict = prediction.verdict  # type: ignore[assignment]
            source = "ml_model"
            confidence = prediction.confidence
            reasons = prediction.reasons
            model_version_out = prediction.model_version

            # Update cached verdict on urls row
            url_record.cached_verdict = verdict
            url_record.cached_confidence = confidence
            url_record.cached_reasons = reasons
            url_record.model_version = model_version_out
            url_record.cached_at = now

    verdict_id = str(uuid.uuid4())
    db.add(
        VerdictRecord(
            verdict_id=verdict_id,
            url_id=url_record.id,
            raw_url=parsed.original_url,
            normalized_url=parsed.normalized_url,
            domain=parsed.host,
            user_id=user_id,
            verdict=verdict,
            source=source,
            confidence=confidence,
            reasons=reasons,
            model_version=model_version_out,
            checked_at=now,
        )
    )
    db.commit()

    return CheckResponse(
        verdict_id=verdict_id,
        url=parsed.original_url,
        normalized_url=parsed.normalized_url,
        domain=parsed.host,
        verdict=verdict,
        source=source,
        confidence=confidence,
        reasons=reasons,
        model_version=model_version_out,
        checked_at=now,
    )
