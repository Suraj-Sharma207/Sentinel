"""Schemas for ML model version history and evaluation metrics."""

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict


class ModelVersionResponse(BaseModel):
    """Registered ML model version and held-out test metrics."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    version: str
    algorithm: str
    artifact_path: str
    f1: float
    precision: float
    recall: float
    accuracy: float
    roc_auc: float
    confusion_matrix: list[list[int]] | None = None
    dataset_summary: dict[str, Any] | None = None
    is_active: bool
    created_at: datetime


RetrainJobStatus = Literal["idle", "running", "completed", "failed"]


class RetrainTriggerResponse(BaseModel):
    """Response returned when triggering asynchronous model retraining."""

    status: RetrainJobStatus
    started_at: datetime | None = None
    message: str
    progress: int = 0
    stage: str | None = None


class RetrainStatusResponse(BaseModel):
    """Current background retrain job state and verified feedback readiness stats."""

    status: RetrainJobStatus
    started_at: datetime | None = None
    finished_at: datetime | None = None
    new_version: str | None = None
    message: str | None = None
    error: str | None = None
    progress: int = 0
    stage: str | None = None
    new_verified_samples: int
    total_verified_samples: int
