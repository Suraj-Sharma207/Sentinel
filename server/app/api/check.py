"""URL phishing evaluation endpoint with Allow/Block overrides, caching, and audit logging."""

import logging

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import (
    get_app_settings,
    get_optional_predictor,
    require_staff_or_admin_key,
)
from app.config import Settings
from app.db.models import ListEntryRecord
from app.db.session import get_db
from app.ml.predictor import PhishingPredictor
from app.schemas.check import (
    CheckRequest,
    CheckResponse,
    PolicyRuleResponse,
    PolicySnapshotResponse,
)
from app.services.url_normalizer import InvalidURLError
from app.services.verdict_service import evaluate_url_verdict

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["check"])


@router.get("/check/policy", response_model=PolicySnapshotResponse)
def get_extension_policy(
    _role: str = Depends(require_staff_or_admin_key),
    db: Session = Depends(get_db),
    predictor: PhishingPredictor | None = Depends(get_optional_predictor),
) -> PolicySnapshotResponse:
    """Return active Allow/Block rules and current model version for extension policy sync."""
    stmt = select(ListEntryRecord).order_by(
        ListEntryRecord.created_at.desc(),
        ListEntryRecord.id.desc(),
    )
    entries = list(db.scalars(stmt))
    return PolicySnapshotResponse(
        model_version=predictor.version if predictor is not None else None,
        rules=[PolicyRuleResponse.model_validate(item) for item in entries],
    )


@router.post("/check", response_model=CheckResponse)
def check_url(
    payload: CheckRequest,
    _role: str = Depends(require_staff_or_admin_key),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    predictor: PhishingPredictor | None = Depends(get_optional_predictor),
) -> CheckResponse:
    """Evaluate a URL in strict precedence: Allow List -> Block List -> Cache -> ML + SHAP."""
    try:
        response = evaluate_url_verdict(
            db,
            raw_url=payload.url,
            user_id=payload.user_id,
            settings=settings,
            predictor=predictor,
        )
    except InvalidURLError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc

    logger.info(
        "URL checked",
        extra={
            "verdict_id": response.verdict_id,
            "domain": response.domain,
            "verdict": response.verdict,
            "confidence": response.confidence,
            "source": response.source,
            "user_id": payload.user_id,
        },
    )
    return response
