"""Integration tests for Day 3 admin verdicts, stats, false-positive reports, and models."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from sqlalchemy import inspect
from sqlalchemy.pool import QueuePool

from app.api.deps import rate_limiter
from app.config import Settings
from app.db.models import ModelVersionRecord
from app.db.session import build_engine
from app.main import create_app
from ml_pipeline.load_data import build_dataset
from ml_pipeline.train import train_and_evaluate


@pytest.fixture()
def admin_client(tmp_path: Path):
    df = build_dataset(use_sample=True)
    model_path = tmp_path / "phishing_model.joblib"
    metrics_path = tmp_path / "phishing_model_metrics.json"
    train_and_evaluate(
        df,
        model_path=model_path,
        metrics_path=metrics_path,
        version="test-day3-v1",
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


def test_admin_endpoints_enforce_admin_key(admin_client: TestClient):
    staff_headers = {"X-API-Key": "test-ext-key"}
    for path in ("/api/verdicts", "/api/verdicts/stats", "/api/reports", "/api/models"):
        assert admin_client.get(path).status_code == 401
        assert admin_client.get(path, headers=staff_headers).status_code == 403


def test_verdicts_history_filters_and_stats(admin_client: TestClient):
    staff_headers = {"X-API-Key": "test-ext-key"}
    admin_headers = {"X-API-Key": "test-admin-key"}

    phish_url = "http://paypa1-secure-verification.xyz/webapps/mpp/signin"
    safe_url = "https://github.com/fastapi/fastapi"

    r1 = admin_client.post(
        "/api/check",
        headers=staff_headers,
        json={"url": phish_url, "user_id": "alex@company.com"},
    )
    r2 = admin_client.post(
        "/api/check",
        headers=staff_headers,
        json={"url": safe_url, "user_id": "priya@company.com"},
    )
    assert r1.status_code == 200
    assert r2.status_code == 200

    history = admin_client.get("/api/verdicts?limit=1&offset=0", headers=admin_headers)
    assert history.status_code == 200
    page = history.json()
    assert page["total"] == 2
    assert len(page["items"]) == 1

    all_history = admin_client.get("/api/verdicts?all=true", headers=admin_headers)
    assert all_history.status_code == 200
    assert all_history.json()["total"] == 2
    assert len(all_history.json()["items"]) == 2

    filtered = admin_client.get(
        "/api/verdicts?verdict=phishing&search=paypa1",
        headers=admin_headers,
    )
    assert filtered.status_code == 200
    assert filtered.json()["total"] == 1
    assert filtered.json()["items"][0]["domain"] == "paypa1-secure-verification.xyz"

    user_search = admin_client.get(
        "/api/verdicts?search=PRIYA@company.com",
        headers=admin_headers,
    )
    assert user_search.status_code == 200
    assert user_search.json()["total"] == 1
    assert user_search.json()["items"][0]["user_id"] == "priya@company.com"

    q_alias_search = admin_client.get(
        "/api/verdicts?q=alex@",
        headers=admin_headers,
    )
    assert q_alias_search.status_code == 200
    assert q_alias_search.json()["total"] == 1
    assert q_alias_search.json()["items"][0]["user_id"] == "alex@company.com"

    stats = admin_client.get("/api/verdicts/stats", headers=admin_headers)
    assert stats.status_code == 200
    stats_body = stats.json()
    assert stats_body["total_checks"] == 2
    assert stats_body["phishing_blocked"] == 1
    assert stats_body["safe_checks"] == 1
    assert stats_body["open_reports"] == 0
    assert stats_body["top_flagged_domains"][0]["domain"] == "paypa1-secure-verification.xyz"
    assert stats_body["top_flagged_domains"][0]["count"] == 1

    # Adding the domain to the Allow List excludes it from top_flagged_domains while preserving KPI totals.
    allow_resp = admin_client.post(
        "/api/lists",
        headers=admin_headers,
        json={
            "list_type": "allow",
            "match_type": "domain",
            "pattern": "Paypa1-Secure-Verification.XYZ",
            "note": "Verified vendor override",
        },
    )
    assert allow_resp.status_code == 201
    allow_id = allow_resp.json()["id"]

    stats_after_allow = admin_client.get("/api/verdicts/stats", headers=admin_headers)
    assert stats_after_allow.status_code == 200
    after_allow_body = stats_after_allow.json()
    assert after_allow_body["phishing_blocked"] == 1
    assert [d["domain"] for d in after_allow_body["top_flagged_domains"]] == []

    # Removing the allow rule lets the domain appear again.
    assert admin_client.delete(f"/api/lists/{allow_id}", headers=admin_headers).status_code == 204
    stats_after_remove = admin_client.get("/api/verdicts/stats", headers=admin_headers)
    assert stats_after_remove.status_code == 200
    assert (
        stats_after_remove.json()["top_flagged_domains"][0]["domain"]
        == "paypa1-secure-verification.xyz"
    )


def test_false_positive_report_flow_and_auto_allow(admin_client: TestClient):
    staff_headers = {"X-API-Key": "test-ext-key"}
    admin_headers = {"X-API-Key": "test-admin-key"}
    target_url = "http://micros0ft-office365-auth.top/login/verify.php"

    check_resp = admin_client.post(
        "/api/check",
        headers=staff_headers,
        json={"url": target_url, "user_id": "alex@company.com"},
    )
    verdict_id = check_resp.json()["verdict_id"]
    assert check_resp.json()["verdict"] == "phishing"

    submit = admin_client.post(
        "/api/reports",
        headers=staff_headers,
        json={
            "verdict_id": verdict_id,
            "normalized_url": target_url,
            "reported_by": "alex@company.com",
            "reason": "Internal vendor portal false positive",
        },
    )
    assert submit.status_code == 201
    report_id = submit.json()["id"]
    assert submit.json()["status"] == "open"

    open_list = admin_client.get("/api/reports?status=open", headers=admin_headers)
    assert open_list.status_code == 200
    items = open_list.json()
    assert len(items) == 1
    assert items[0]["domain"] == "micros0ft-office365-auth.top"
    assert items[0]["verdict"] == "phishing"
    assert items[0]["source"] == "ml_model"
    assert isinstance(items[0]["confidence"], float)
    assert len(items[0]["reasons"]) >= 1

    # q search must match employee, URL/domain, and reason comment case-insensitively.
    assert len(admin_client.get("/api/reports?q=ALEX@", headers=admin_headers).json()) == 1
    assert len(admin_client.get("/api/reports?q=vendor%20portal", headers=admin_headers).json()) == 1
    assert len(admin_client.get("/api/reports?q=nonexistent-term", headers=admin_headers).json()) == 0

    resolved = admin_client.patch(
        f"/api/reports/{report_id}",
        headers=admin_headers,
        json={
            "status": "resolved",
            "add_to_allow_list": True,
            "match_type": "domain",
            "note": "Verified vendor portal",
            "resolved_by": "secops@company.com",
        },
    )
    assert resolved.status_code == 200
    assert resolved.json()["status"] == "resolved"
    assert resolved.json()["resolved_at"] is not None

    resolved_list = admin_client.get("/api/reports?status=resolved", headers=admin_headers)
    assert resolved_list.status_code == 200
    assert resolved_list.json()[0]["admin_note"] == "Verified vendor portal"

    # After allow-listing the entire domain via report resolution, any path under it returns safe via allow_list.
    recheck = admin_client.post(
        "/api/check",
        headers=staff_headers,
        json={"url": "http://micros0ft-office365-auth.top/other-page"},
    )
    assert recheck.status_code == 200
    assert recheck.json()["verdict"] == "safe"
    assert recheck.json()["source"] == "allow_list"


def test_models_endpoint_lists_active_version(admin_client: TestClient):
    admin_headers = {"X-API-Key": "test-admin-key"}
    staff_headers = {"X-API-Key": "test-ext-key"}
    resp = admin_client.get("/api/models", headers=admin_headers)
    assert resp.status_code == 200
    models = resp.json()
    assert len(models) >= 1
    assert models[0]["version"] == "test-day3-v1"
    assert models[0]["is_active"] is True
    assert models[0]["f1"] >= 0.92

    # Register a secondary inactive model version and test activation endpoint.
    second_id = "22222222-2222-2222-2222-222222222222"
    with admin_client.app.state.session_factory() as db:
        db.add(
            ModelVersionRecord(
                id=second_id,
                version="test-day3-v2",
                algorithm="RandomForestClassifier",
                artifact_path=models[0]["artifact_path"],
                f1=0.96,
                precision=0.97,
                recall=0.95,
                accuracy=0.96,
                roc_auc=0.99,
                confusion_matrix=[[80, 2], [4, 76]],
                dataset_summary={"total_samples": 162},
                is_active=False,
            )
        )
        db.commit()

    assert admin_client.post(f"/api/models/{second_id}/activate").status_code == 401
    assert (
        admin_client.post(f"/api/models/{second_id}/activate", headers=staff_headers).status_code
        == 403
    )
    assert (
        admin_client.post(
            "/api/models/00000000-0000-0000-0000-000000000000/activate",
            headers=admin_headers,
        ).status_code
        == 404
    )

    activated = admin_client.post(f"/api/models/{second_id}/activate", headers=admin_headers)
    assert activated.status_code == 200
    assert activated.json()["version"] == "test-day3-v2"
    assert activated.json()["is_active"] is True

    after_models = admin_client.get("/api/models", headers=admin_headers).json()
    active_flags = {m["version"]: m["is_active"] for m in after_models}
    assert active_flags["test-day3-v2"] is True
    assert active_flags["test-day3-v1"] is False


def test_cors_allows_chrome_extension_origin(admin_client: TestClient):
    resp = admin_client.options(
        "/api/check",
        headers={
            "Origin": "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
            "Access-Control-Request-Method": "POST",
        },
    )
    assert resp.status_code == 200
    assert (
        resp.headers.get("access-control-allow-origin")
        == "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
    )


def test_postgres_queuepool_indexes_and_single_query_pagination(admin_client: TestClient):
    pg_engine = build_engine("postgresql+psycopg2://postgres:postgres@localhost:5432/sentinel")
    try:
        assert isinstance(pg_engine.pool, QueuePool)
        assert pg_engine.pool.size() == 5
        assert pg_engine.pool._max_overflow == 10
        assert pg_engine.pool._pre_ping is True
        assert pg_engine.pool._recycle == 240
    finally:
        pg_engine.dispose()

    inspector = inspect(admin_client.app.state.engine)
    verdict_indexes = {idx["name"] for idx in inspector.get_indexes("verdicts")}
    report_indexes = {idx["name"] for idx in inspector.get_indexes("reports")}
    assert "ix_verdicts_checked_at" in verdict_indexes
    assert "ix_verdicts_verdict_source" in verdict_indexes
    assert "ix_reports_status_created_at" in report_indexes

    staff_headers = {"X-API-Key": "test-ext-key"}
    admin_headers = {"X-API-Key": "test-admin-key"}
    c1 = admin_client.post(
        "/api/check", headers=staff_headers, json={"url": "https://example.org/a"}
    ).json()
    c2 = admin_client.post(
        "/api/check", headers=staff_headers, json={"url": "https://example.org/b"}
    ).json()
    assert c1["verdict_id"] and c2["verdict_id"]

    beyond_page = admin_client.get("/api/verdicts?limit=1&offset=10", headers=admin_headers)
    assert beyond_page.status_code == 200
    assert beyond_page.json()["total"] == 2
    assert beyond_page.json()["items"] == []

    admin_client.post(
        "/api/reports",
        headers=staff_headers,
        json={"verdict_id": c1["verdict_id"], "normalized_url": "https://example.org/a"},
    )
    admin_client.post(
        "/api/reports",
        headers=staff_headers,
        json={"verdict_id": c2["verdict_id"], "normalized_url": "https://example.org/b"},
    )
    paged_reports = admin_client.get("/api/reports?limit=1&offset=0", headers=admin_headers)
    assert paged_reports.status_code == 200
    assert paged_reports.headers.get("x-total-count") == "2"
    assert len(paged_reports.json()) == 1
