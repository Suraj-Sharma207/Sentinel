"""Tests for background model retraining API endpoints and candidate registration."""

import subprocess
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api import models as models_api
from app.api.deps import rate_limiter
from app.config import Settings
from app.db.models import ListEntryRecord, ModelVersionRecord, ReportRecord
from app.main import create_app
from ml_pipeline.load_data import build_dataset
from ml_pipeline.retrain import run_retrain
from ml_pipeline.train import train_and_evaluate


@pytest.fixture(autouse=True)
def reset_retrain_state():
    """Ensure retrain background state starts clean for each test."""
    reset_payload = {
        "status": "idle",
        "started_at": None,
        "finished_at": None,
        "new_version": None,
        "message": None,
        "error": None,
        "progress": 0,
        "stage": None,
    }
    with models_api._retrain_lock:
        models_api._retrain_state.update(reset_payload)
    yield
    with models_api._retrain_lock:
        models_api._retrain_state.update(reset_payload)


@pytest.fixture()
def admin_client(tmp_path: Path):
    df = build_dataset(use_sample=True)
    model_path = tmp_path / "phishing_model.joblib"
    metrics_path = tmp_path / "phishing_model_metrics.json"
    train_and_evaluate(
        df,
        model_path=model_path,
        metrics_path=metrics_path,
        version="v1.0.1",
    )

    settings = Settings(
        _env_file=None,
        extension_api_key="test-ext-key",
        admin_api_key="test-admin-key",
        database_url="sqlite:///:memory:",
        model_path=str(model_path),
        model_metrics_path=str(metrics_path),
        rate_limit_requests=100,
        rate_limit_window_seconds=60,
    )
    app = create_app(settings)
    rate_limiter.reset()

    with TestClient(app) as client:
        yield client


def test_retrain_status_requires_admin_and_counts_verified_feedback(admin_client: TestClient):
    assert admin_client.get("/api/models/retrain/status").status_code == 401
    assert (
        admin_client.get(
            "/api/models/retrain/status", headers={"X-API-Key": "test-ext-key"}
        ).status_code
        == 403
    )

    session_factory = admin_client.app.state.session_factory
    now = datetime.now(timezone.utc)
    with session_factory() as db:
        latest_model = db.query(ModelVersionRecord).first()
        assert latest_model is not None
        latest_model.created_at = now - timedelta(hours=2)

        # Older resolved report (counts toward total, NOT new)
        db.add(
            ReportRecord(
                normalized_url="https://old-safe.example.com/",
                reported_by="user1@company.com",
                reason="False positive",
                status="resolved",
                created_at=now - timedelta(hours=4),
                resolved_at=now - timedelta(hours=3),
            )
        )
        # New resolved report (counts toward BOTH new and total)
        db.add(
            ReportRecord(
                normalized_url="https://new-safe.example.com/portal",
                reported_by="user2@company.com",
                reason="Verified legit",
                status="resolved",
                created_at=now - timedelta(hours=1),
                resolved_at=now - timedelta(minutes=30),
            )
        )
        # Open report (ignored)
        db.add(
            ReportRecord(
                normalized_url="https://pending.example.com/",
                reported_by="user3@company.com",
                reason="Still open",
                status="open",
                created_at=now - timedelta(minutes=15),
            )
        )
        # New URL-scoped allow rule (counts toward BOTH)
        db.add(
            ListEntryRecord(
                list_type="allow",
                match_type="url",
                pattern="https://partner.example.com/sso",
                note="Trusted partner SSO",
                created_by="admin",
                created_at=now - timedelta(minutes=20),
            )
        )
        # Domain-scoped rule (not a specific URL sample, ignored)
        db.add(
            ListEntryRecord(
                list_type="block",
                match_type="domain",
                pattern="bad-domain.example",
                note="Domain rule",
                created_by="admin",
                created_at=now - timedelta(minutes=10),
            )
        )
        db.commit()

    resp = admin_client.get("/api/models/retrain/status", headers={"X-API-Key": "test-admin-key"})
    assert resp.status_code == 200
    payload = resp.json()
    assert payload["status"] == "idle"
    assert payload["new_verified_samples"] == 2
    assert payload["total_verified_samples"] == 3


def _seed_new_resolved_report(admin_client: TestClient) -> None:
    session_factory = admin_client.app.state.session_factory
    now = datetime.now(timezone.utc)
    with session_factory() as db:
        latest_model = db.query(ModelVersionRecord).first()
        if latest_model is not None:
            latest_model.created_at = now - timedelta(hours=1)
        db.add(
            ReportRecord(
                normalized_url="https://verified-safe.example.com/login",
                reported_by="analyst@company.com",
                reason="Confirmed safe internal SSO",
                status="resolved",
                created_at=now - timedelta(minutes=10),
                resolved_at=now - timedelta(minutes=5),
            )
        )
        db.commit()


def test_retrain_rejects_when_no_new_feedback_unless_forced(
    admin_client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    admin_headers = {"X-API-Key": "test-admin-key"}
    monkeypatch.setattr(
        models_api,
        "_run_retrain_command",
        lambda: subprocess.CompletedProcess(
            args=["python", "-m", "ml_pipeline.retrain"],
            returncode=0,
            stdout="Registered candidate model v1.0.2 -> models/versions/v1.0.2/phishing_model.joblib (is_active=False)\n",
            stderr="",
        ),
    )

    blocked = admin_client.post("/api/models/retrain", headers=admin_headers)
    assert blocked.status_code == 400
    assert "no new verified feedback" in blocked.json()["detail"].lower()

    forced = admin_client.post("/api/models/retrain?force=true", headers=admin_headers)
    assert forced.status_code == 202


def test_retrain_trigger_concurrency_lock_and_completion(
    admin_client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    admin_headers = {"X-API-Key": "test-admin-key"}
    _seed_new_resolved_report(admin_client)
    started = threading.Event()
    release = threading.Event()

    def fake_run_retrain():
        started.set()
        assert release.wait(timeout=5)
        return subprocess.CompletedProcess(
            args=["python", "-m", "ml_pipeline.retrain"],
            returncode=0,
            stdout=(
                "Candidate Version : v1.0.2\n"
                "Registered candidate model v1.0.2 -> models/versions/v1.0.2/phishing_model.joblib (is_active=False)\n"
            ),
            stderr="",
        )

    monkeypatch.setattr(models_api, "_run_retrain_command", fake_run_retrain)

    first = admin_client.post("/api/models/retrain", headers=admin_headers)
    assert first.status_code == 202
    assert first.json()["status"] == "running"

    assert started.wait(timeout=2)

    conflict = admin_client.post("/api/models/retrain", headers=admin_headers)
    assert conflict.status_code == 409
    assert "already in progress" in conflict.json()["detail"].lower()

    release.set()

    deadline = time.monotonic() + 3.0
    status_payload = {}
    while time.monotonic() < deadline:
        poll = admin_client.get("/api/models/retrain/status", headers=admin_headers)
        assert poll.status_code == 200
        status_payload = poll.json()
        if status_payload["status"] != "running":
            break
        time.sleep(0.05)

    assert status_payload["status"] == "completed"
    assert status_payload["new_version"] == "v1.0.2"
    assert status_payload["progress"] == 100
    assert status_payload["stage"] == "Completed"
    assert status_payload["error"] is None


def test_retrain_failure_populates_error_status(
    admin_client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    admin_headers = {"X-API-Key": "test-admin-key"}
    _seed_new_resolved_report(admin_client)

    def fake_failed_retrain():
        return subprocess.CompletedProcess(
            args=["python", "-m", "ml_pipeline.retrain"],
            returncode=1,
            stdout=(
                "Candidate F1 (0.7100) is below minimum threshold (0.9000). "
                "Active model was NOT changed (pass --force to override).\n"
            ),
            stderr="",
        )

    monkeypatch.setattr(models_api, "_run_retrain_command", fake_failed_retrain)

    resp = admin_client.post("/api/models/retrain", headers=admin_headers)
    assert resp.status_code == 202

    deadline = time.monotonic() + 3.0
    status_payload = {}
    while time.monotonic() < deadline:
        poll = admin_client.get("/api/models/retrain/status", headers=admin_headers)
        assert poll.status_code == 200
        status_payload = poll.json()
        if status_payload["status"] != "running":
            break
        time.sleep(0.05)

    assert status_payload["status"] == "failed"
    assert status_payload["progress"] == 0
    assert "below minimum threshold" in (status_payload["error"] or "")


def test_run_retrain_register_candidate_keeps_active_model_unchanged(tmp_path: Path):
    model_path = tmp_path / "models" / "phishing_model.joblib"
    metrics_path = tmp_path / "models" / "phishing_model_metrics.json"
    db_path = tmp_path / "retrain_candidate.db"

    df = build_dataset(use_sample=True)
    active_report = train_and_evaluate(
        df,
        model_path=model_path,
        metrics_path=metrics_path,
        version="v1.0.1",
    )

    settings = Settings(
        _env_file=None,
        database_url=f"sqlite:///{db_path.as_posix()}",
        model_path=str(model_path),
        model_metrics_path=str(metrics_path),
    )

    # Seed DB with existing active v1.0.1 + verified URL feedback
    from app.db.models import Base
    from app.db.session import build_engine, create_session_factory
    from ml_pipeline.retrain import register_model_in_db

    register_model_in_db(settings, active_report, artifact_path=model_path, activate=True)
    engine = build_engine(settings.sqlalchemy_database_url)
    Base.metadata.create_all(bind=engine)
    session_factory = create_session_factory(engine)
    with session_factory() as db:
        db.add(
            ReportRecord(
                normalized_url="https://docs.python.org/3/",
                reported_by="staff@company.com",
                reason="Verified safe",
                status="resolved",
            )
        )
        db.add(
            ListEntryRecord(
                list_type="block",
                match_type="url",
                pattern="http://evil-login-phish.xyz/verify",
                note="Confirmed phish",
                created_by="admin",
            )
        )
        db.commit()
    engine.dispose()

    exit_code = run_retrain(
        settings=settings,
        use_sample=True,
        include_resolved_reports=True,
        min_f1=0.0,
        register_candidate_only=True,
    )
    assert exit_code == 0

    candidate_model = tmp_path / "models" / "versions" / "v1.0.2" / "phishing_model.joblib"
    assert candidate_model.exists()

    # Active metrics file remains v1.0.1, and DB has v1.0.1 active + v1.0.2 inactive candidate
    import json

    assert json.loads(metrics_path.read_text(encoding="utf-8"))["version"] == "v1.0.1"

    engine = build_engine(settings.sqlalchemy_database_url)
    session_factory = create_session_factory(engine)
    with session_factory() as db:
        rows = {row.version: row for row in db.query(ModelVersionRecord).all()}
    engine.dispose()

    assert rows["v1.0.1"].is_active is True
    assert rows["v1.0.2"].is_active is False
    assert Path(rows["v1.0.2"].artifact_path).resolve() == candidate_model.resolve()
