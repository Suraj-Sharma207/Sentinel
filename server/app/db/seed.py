"""Idempotent startup database seeder for model_versions and sample allow/block lists."""

import json
import logging
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.config import Settings
from app.db.models import ListEntryRecord, ModelVersionRecord

logger = logging.getLogger(__name__)


def _seed_active_model(
    session: Session,
    settings: Settings,
    *,
    loaded_version: str | None = None,
) -> None:
    metrics_path = settings.resolved_metrics_path
    payload: dict[str, Any] = {}
    if metrics_path.exists():
        try:
            payload = json.loads(metrics_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError, TypeError, ValueError) as exc:
            logger.warning("Could not parse metrics file %s: %s", metrics_path, exc)

    version = str(payload.get("version") or loaded_version or "").strip()
    if not version:
        return

    existing = session.scalar(
        select(ModelVersionRecord).where(ModelVersionRecord.version == version)
    )
    has_active = session.scalar(
        select(ModelVersionRecord.id).where(ModelVersionRecord.is_active.is_(True))
    )

    if existing is not None:
        if has_active is None:
            existing.is_active = True
            session.commit()
        return

    metrics = payload.get("metrics") or {}
    session.execute(update(ModelVersionRecord).values(is_active=False))
    session.add(
        ModelVersionRecord(
            version=version,
            algorithm=str(payload.get("algorithm") or "RandomForestClassifier"),
            artifact_path=str(settings.resolved_model_path),
            f1=float(metrics.get("f1", 0.0)),
            precision=float(metrics.get("precision", 0.0)),
            recall=float(metrics.get("recall", 0.0)),
            accuracy=float(metrics.get("accuracy", 0.0)),
            roc_auc=float(metrics.get("roc_auc", 0.0)),
            confusion_matrix=metrics.get("confusion_matrix"),
            dataset_summary=payload.get("dataset_summary"),
            is_active=True,
        )
    )
    session.commit()
    logger.info("Registered active model version %s in model_versions", version)


def _seed_sample_lists(session: Session) -> None:
    list_count = session.scalar(select(func.count(ListEntryRecord.id))) or 0
    if list_count > 0:
        return

    session.add_all(
        [
            ListEntryRecord(
                list_type="allow",
                match_type="domain",
                pattern="trusted-partner.example",
                note="Sample allowed company partner domain",
                created_by="system-seed",
            ),
            ListEntryRecord(
                list_type="block",
                match_type="domain",
                pattern="evil-phishing-demo.xyz",
                note="Sample blocked phishing domain",
                created_by="system-seed",
            ),
        ]
    )
    session.commit()
    logger.info("Seeded sample Allow/Block list entries")


def seed_database(
    session: Session,
    settings: Settings,
    *,
    loaded_version: str | None = None,
) -> None:
    """Idempotently register active model version and seed sample lists if empty."""
    _seed_active_model(session, settings, loaded_version=loaded_version)
    _seed_sample_lists(session)
