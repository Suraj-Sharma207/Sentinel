"""Admin endpoints for viewing and activating registered model versions."""

import logging
import re
import subprocess
import sys
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.api.deps import require_admin_key
from app.config import PROJECT_ROOT
from app.db.models import ListEntryRecord, ModelVersionRecord, ReportRecord
from app.db.session import get_db
from app.ml.predictor import PhishingPredictor
from app.schemas.models import (
    ModelVersionResponse,
    RetrainStatusResponse,
    RetrainTriggerResponse,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/models", tags=["models"])

_retrain_lock = threading.Lock()
_retrain_state: dict[str, Any] = {
    "status": "idle",
    "started_at": None,
    "finished_at": None,
    "new_version": None,
    "message": None,
    "error": None,
    "progress": 0,
    "stage": None,
}
_STAGE_RE = re.compile(r"^\[STAGE:(\d+)\]\s*(.+)$")


def _as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def count_verified_feedback(db: Session) -> tuple[int, int]:
    """Return (new_verified_samples, total_verified_samples) since the latest registered model."""
    latest_created_at = _as_utc(
        db.scalar(
            select(ModelVersionRecord.created_at)
            .order_by(ModelVersionRecord.created_at.desc(), ModelVersionRecord.id.desc())
            .limit(1)
        )
    )

    if latest_created_at is None:
        counts_row = db.execute(
            select(
                select(func.count(ReportRecord.id))
                .where(ReportRecord.status == "resolved")
                .scalar_subquery()
                .label("total_reports"),
                select(func.count(ListEntryRecord.id))
                .where(ListEntryRecord.match_type == "url")
                .scalar_subquery()
                .label("total_rules"),
            )
        ).one()
        total_verified = int(counts_row.total_reports or 0) + int(counts_row.total_rules or 0)
        return total_verified, total_verified

    report_ts = func.coalesce(ReportRecord.resolved_at, ReportRecord.created_at)
    counts_row = db.execute(
        select(
            select(func.count(ReportRecord.id))
            .where(ReportRecord.status == "resolved")
            .scalar_subquery()
            .label("total_reports"),
            select(func.count(ReportRecord.id))
            .where(
                ReportRecord.status == "resolved",
                report_ts > latest_created_at,
            )
            .scalar_subquery()
            .label("new_reports"),
            select(func.count(ListEntryRecord.id))
            .where(ListEntryRecord.match_type == "url")
            .scalar_subquery()
            .label("total_rules"),
            select(func.count(ListEntryRecord.id))
            .where(
                ListEntryRecord.match_type == "url",
                ListEntryRecord.created_at > latest_created_at,
            )
            .scalar_subquery()
            .label("new_rules"),
        )
    ).one()
    total_verified = int(counts_row.total_reports or 0) + int(counts_row.total_rules or 0)
    new_verified = int(counts_row.new_reports or 0) + int(counts_row.new_rules or 0)
    return new_verified, total_verified


def _parse_candidate_version(output: str) -> str | None:
    match = re.search(r"Registered candidate model\s+(\S+)", output)
    if match:
        return match.group(1)
    fallback = re.search(r"Candidate Version\s*:\s*(\S+)", output)
    return fallback.group(1) if fallback else None


def _extract_error_message(stderr: str, stdout: str, returncode: int) -> str:
    for text in (stderr, stdout):
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        if lines:
            return lines[-1]
    return f"Retraining process exited with code {returncode}."


def _run_retrain_command() -> subprocess.CompletedProcess[str]:
    """Execute the offline retraining CLI as an isolated subprocess and stream stage updates."""
    cmd = [
        sys.executable,
        "-m",
        "ml_pipeline.retrain",
        "--include-resolved-reports",
        "--register-candidate",
    ]
    processed_dataset = PROJECT_ROOT / "data" / "processed" / "dataset.csv"
    if processed_dataset.exists():
        cmd.extend(["--dataset", str(processed_dataset)])

    proc = subprocess.Popen(
        cmd,
        cwd=str(PROJECT_ROOT / "server"),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )
    output_lines: list[str] = []
    if proc.stdout is not None:
        for line in proc.stdout:
            output_lines.append(line)
            match = _STAGE_RE.match(line.strip())
            if match:
                pct = max(0, min(99, int(match.group(1))))
                stage_label = match.group(2).strip()
                with _retrain_lock:
                    if _retrain_state["status"] == "running":
                        _retrain_state["progress"] = max(_retrain_state["progress"], pct)
                        _retrain_state["stage"] = stage_label

    returncode = proc.wait()
    return subprocess.CompletedProcess(
        args=cmd,
        returncode=returncode,
        stdout="".join(output_lines),
        stderr="",
    )


def _execute_retrain_job() -> None:
    try:
        completed = _run_retrain_command()
        finished_at = datetime.now(timezone.utc)
        stdout = completed.stdout or ""
        stderr = completed.stderr or ""
        if completed.returncode == 0:
            new_version = _parse_candidate_version(stdout)
            message = (
                f"Model {new_version} trained successfully."
                if new_version
                else "Model retraining completed successfully."
            )
            with _retrain_lock:
                _retrain_state.update(
                    {
                        "status": "completed",
                        "finished_at": finished_at,
                        "new_version": new_version,
                        "message": message,
                        "error": None,
                        "progress": 100,
                        "stage": "Completed",
                    }
                )
        else:
            error_msg = _extract_error_message(stderr, stdout, completed.returncode)
            with _retrain_lock:
                _retrain_state.update(
                    {
                        "status": "failed",
                        "finished_at": finished_at,
                        "message": "Model retraining failed.",
                        "error": error_msg,
                        "progress": 0,
                        "stage": None,
                    }
                )
    except (OSError, subprocess.SubprocessError, ValueError, RuntimeError):
        logger.exception("Background retraining task failed unexpectedly")
        with _retrain_lock:
            _retrain_state.update(
                {
                    "status": "failed",
                    "finished_at": datetime.now(timezone.utc),
                    "message": "Model retraining failed.",
                    "error": "Unexpected error during model retraining.",
                    "progress": 0,
                    "stage": None,
                }
            )


@router.get("", response_model=list[ModelVersionResponse])
def list_models(
    _role: str = Depends(require_admin_key),
    db: Session = Depends(get_db),
) -> list[ModelVersionRecord]:
    """Return all registered model versions ordered newest first."""
    stmt = select(ModelVersionRecord).order_by(
        ModelVersionRecord.created_at.desc(),
        ModelVersionRecord.id.desc(),
    )
    return list(db.scalars(stmt))


@router.get("/retrain/status", response_model=RetrainStatusResponse)
def get_retrain_status(
    _role: str = Depends(require_admin_key),
    db: Session = Depends(get_db),
) -> RetrainStatusResponse:
    """Return current background retraining job status and verified feedback readiness stats."""
    new_verified, total_verified = count_verified_feedback(db)
    with _retrain_lock:
        snapshot = dict(_retrain_state)
    return RetrainStatusResponse(
        **snapshot,
        new_verified_samples=new_verified,
        total_verified_samples=total_verified,
    )


@router.post(
    "/retrain",
    response_model=RetrainTriggerResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
def trigger_model_retrain(
    force: bool = Query(default=False),
    _role: str = Depends(require_admin_key),
    db: Session = Depends(get_db),
) -> RetrainTriggerResponse:
    """Trigger asynchronous candidate model retraining off the main FastAPI event loop."""
    with _retrain_lock:
        if _retrain_state["status"] == "running":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Model retraining is already in progress.",
            )

    if not force:
        new_verified, _ = count_verified_feedback(db)
        if new_verified == 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="No new verified feedback has been added since the latest model version.",
            )

    started_at = datetime.now(timezone.utc)
    with _retrain_lock:
        if _retrain_state["status"] == "running":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Model retraining is already in progress.",
            )
        _retrain_state.update(
            {
                "status": "running",
                "started_at": started_at,
                "finished_at": None,
                "new_version": None,
                "message": "Model retraining started in the background.",
                "error": None,
                "progress": 8,
                "stage": "Starting training",
            }
        )

    worker = threading.Thread(
        target=_execute_retrain_job,
        name="sentinel-model-retrain",
        daemon=True,
    )
    worker.start()

    return RetrainTriggerResponse(
        status="running",
        started_at=started_at,
        message="Model retraining started in the background.",
        progress=8,
        stage="Starting training",
    )


@router.post("/{model_id}/activate", response_model=ModelVersionResponse)
def activate_model_version(
    model_id: UUID,
    request: Request,
    _role: str = Depends(require_admin_key),
    db: Session = Depends(get_db),
) -> ModelVersionRecord:
    """Promote or roll back the active model version and refresh the in-memory predictor if available."""
    target = db.get(ModelVersionRecord, str(model_id))
    if target is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Model version not found.",
        )

    db.execute(update(ModelVersionRecord).values(is_active=False))
    target.is_active = True
    db.commit()
    db.refresh(target)

    artifact_candidate = Path(target.artifact_path)
    if not artifact_candidate.is_absolute():
        artifact_candidate = (PROJECT_ROOT / artifact_candidate).resolve()
    if artifact_candidate.exists():
        try:
            request.app.state.predictor = PhishingPredictor.from_joblib(artifact_candidate)
        except (OSError, ValueError, TypeError, RuntimeError) as exc:  # pragma: no cover - defensive runtime reload
            logger.warning(
                "Activated model %s in DB, but failed to reload artifact %s: %s",
                target.version,
                artifact_candidate,
                exc,
            )

    return target
