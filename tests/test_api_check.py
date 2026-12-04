"""Integration tests for FastAPI /health and /api/check endpoints."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.api.deps import rate_limiter
from app.config import Settings
from app.main import create_app
from ml_pipeline.load_data import build_dataset
from ml_pipeline.train import train_and_evaluate


@pytest.fixture()
def api_client(tmp_path: Path):
    df = build_dataset(use_sample=True)
    model_path = tmp_path / "phishing_model.joblib"
    metrics_path = tmp_path / "phishing_model_metrics.json"
    train_and_evaluate(df, model_path=model_path, metrics_path=metrics_path, version="test-api-v1")

    settings = Settings(
        _env_file=None,
        extension_api_key="test-ext-key",
        admin_api_key="test-admin-key",
        database_url="sqlite:///:memory:",
        model_path=str(model_path),
        model_metrics_path=str(metrics_path),
        rate_limit_requests=5,
        rate_limit_window_seconds=60,
    )
    app = create_app(settings)
    rate_limiter.reset()

    with TestClient(app) as client:
        yield client


def test_health_endpoint(api_client: TestClient):
    resp = api_client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["model_loaded"] is True
    assert body["model_version"] == "test-api-v1"
    assert body["db_connected"] is True


def test_check_requires_valid_api_key(api_client: TestClient):
    no_key = api_client.post("/api/check", json={"url": "https://google.com"})
    assert no_key.status_code == 401

    bad_key = api_client.post(
        "/api/check",
        headers={"X-API-Key": "wrong-key"},
        json={"url": "https://google.com"},
    )
    assert bad_key.status_code == 401

    blank_key = api_client.post(
        "/api/check",
        headers={"X-API-Key": "   "},
        json={"url": "https://google.com"},
    )
    assert blank_key.status_code == 401

    with pytest.raises(ValidationError):
        Settings(_env_file=None, extension_api_key="   ", admin_api_key="valid-admin")
    with pytest.raises(ValidationError):
        Settings(_env_file=None, extension_api_key="valid-ext", admin_api_key="")

    safe_cors = Settings(
        _env_file=None,
        cors_origins="*, http://localhost:5173 , *",
    )
    assert safe_cors.cors_origin_list == ["http://localhost:5173"]


def test_check_phishing_and_safe_urls(api_client: TestClient):
    headers = {"X-API-Key": "test-ext-key"}

    phish_resp = api_client.post(
        "/api/check",
        headers=headers,
        json={
            "url": "http://micros0ft-office365-auth.top/login/verify.php",
            "user_id": "alex@company.com",
        },
    )
    assert phish_resp.status_code == 200
    phish_data = phish_resp.json()
    assert phish_data["verdict"] == "phishing"
    assert phish_data["source"] == "ml_model"
    assert len(phish_data["reasons"]) >= 2
    assert phish_data["model_version"] == "test-api-v1"

    safe_resp = api_client.post(
        "/api/check",
        headers=headers,
        json={"url": "https://docs.python.org/3/library/urllib.parse.html"},
    )
    assert safe_resp.status_code == 200
    safe_data = safe_resp.json()
    assert safe_data["verdict"] == "safe"
    assert len(safe_data["reasons"]) >= 2


def test_check_rejects_malformed_url(api_client: TestClient):
    headers = {"X-API-Key": "test-ext-key"}
    oversized = "https://example.com/" + ("a" * 2040)
    for bad_url in ("javascript:alert(1)", "", "   ", oversized):
        resp = api_client.post("/api/check", headers=headers, json={"url": bad_url})
        assert resp.status_code == 422


def test_clean_boot_seeds_default_model_and_sample_lists():
    settings = Settings(
        _env_file=None,
        extension_api_key="boot-ext-key",
        admin_api_key="boot-admin-key",
        database_url="sqlite:///:memory:",
    )
    app = create_app(settings)
    rate_limiter.reset()

    with TestClient(app) as client:
        health = client.get("/health")
        assert health.status_code == 200
        health_body = health.json()
        assert health_body["status"] == "ok"
        assert health_body["model_loaded"] is True
        assert health_body["db_connected"] is True

        lists_resp = client.get("/api/lists", headers={"X-API-Key": "boot-admin-key"})
        assert lists_resp.status_code == 200
        assert len(lists_resp.json()) >= 2

        models_resp = client.get("/api/models", headers={"X-API-Key": "boot-admin-key"})
        assert models_resp.status_code == 200
        assert any(m["is_active"] for m in models_resp.json())


def test_rate_limit_returns_429(api_client: TestClient):
    headers = {"X-API-Key": "test-ext-key"}
    for _ in range(5):
        ok = api_client.post("/api/check", headers=headers, json={"url": "https://google.com"})
        assert ok.status_code == 200

    limited = api_client.post("/api/check", headers=headers, json={"url": "https://google.com"})
    assert limited.status_code == 429
    assert "Retry-After" in limited.headers


def test_policy_endpoint_requires_api_key_and_returns_rules(api_client: TestClient):
    unauth = api_client.get("/api/check/policy")
    assert unauth.status_code == 401

    resp = api_client.get("/api/check/policy", headers={"X-API-Key": "test-ext-key"})
    assert resp.status_code == 200
    payload = resp.json()
    assert payload["model_version"] == "test-api-v1"
    assert isinstance(payload["rules"], list)
    assert any(rule["list_type"] in {"allow", "block"} for rule in payload["rules"])


def test_rate_limit_handles_same_lan_and_wfh_staff(api_client: TestClient):
    # 50 employees sharing one office NAT IP with distinct X-Client-ID headers
    # each perform 4 checks (200 total) without failing.
    for emp_idx in range(50):
        headers = {
            "X-API-Key": "test-ext-key",
            "X-Forwarded-For": "203.0.113.50",
            "X-Client-ID": f"emp-{emp_idx}",
        }
        for _ in range(4):
            ok = api_client.post(
                "/api/check",
                headers=headers,
                json={"url": "https://google.com"},
            )
            assert ok.status_code == 200

    # emp-0 hits their own per-client limit on the 6th check (429),
    # while coworker emp-49 on the same office LAN still succeeds (200).
    emp0_5th = api_client.post(
        "/api/check",
        headers={
            "X-API-Key": "test-ext-key",
            "X-Forwarded-For": "203.0.113.50",
            "X-Client-ID": "emp-0",
        },
        json={"url": "https://google.com"},
    )
    assert emp0_5th.status_code == 200

    abusive = api_client.post(
        "/api/check",
        headers={
            "X-API-Key": "test-ext-key",
            "X-Forwarded-For": "203.0.113.50",
            "X-Client-ID": "emp-0",
        },
        json={"url": "https://google.com"},
    )
    assert abusive.status_code == 429

    coworker = api_client.post(
        "/api/check",
        headers={
            "X-API-Key": "test-ext-key",
            "X-Forwarded-For": "203.0.113.50",
            "X-Client-ID": "emp-49",
        },
        json={"url": "https://google.com"},
    )
    assert coworker.status_code == 200

    # WFH employees with separate X-Forwarded-For IPs get independent buckets even without X-Client-ID.
    for wfh_ip in ("198.51.100.10", "198.51.100.11"):
        for _ in range(5):
            wfh_resp = api_client.post(
                "/api/check",
                headers={"X-API-Key": "test-ext-key", "X-Forwarded-For": wfh_ip},
                json={"url": "https://google.com"},
            )
            assert wfh_resp.status_code == 200
