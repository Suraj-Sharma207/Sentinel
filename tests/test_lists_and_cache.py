"""Tests for Allow/Block list overrides, verdict caching, audit logging, and admin auth."""

from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.api.deps import rate_limiter
from app.config import Settings
from app.db.models import ListEntryRecord, ModelVersionRecord, VerdictRecord
from app.main import create_app
from ml_pipeline.load_data import build_dataset
from ml_pipeline.train import train_and_evaluate


@pytest.fixture()
def phase2_client(tmp_path: Path):
    df = build_dataset(use_sample=True)
    model_path = tmp_path / "phishing_model.joblib"
    metrics_path = tmp_path / "phishing_model_metrics.json"
    train_and_evaluate(
        df,
        model_path=model_path,
        metrics_path=metrics_path,
        version="test-phase2-v1",
    )

    settings = Settings(
        _env_file=None,
        extension_api_key="test-ext-key",
        admin_api_key="test-admin-key",
        database_url="sqlite:///:memory:",
        model_path=str(model_path),
        model_metrics_path=str(metrics_path),
        cache_ttl_hours=24.0,
        rate_limit_requests=100,
        rate_limit_window_seconds=60,
    )
    app = create_app(settings)
    rate_limiter.reset()

    with TestClient(app) as client:
        yield client, app


def test_startup_seeding_registers_model_and_sample_lists(phase2_client):
    client, app = phase2_client
    admin_headers = {"X-API-Key": "test-admin-key"}

    lists_resp = client.get("/api/lists", headers=admin_headers)
    assert lists_resp.status_code == 200
    entries = lists_resp.json()
    assert len(entries) == 2
    assert {entry["list_type"] for entry in entries} == {"allow", "block"}

    with app.state.session_factory() as db:
        active_model = db.scalar(
            select(ModelVersionRecord).where(ModelVersionRecord.is_active.is_(True))
        )
        assert active_model is not None
        assert active_model.version == "test-phase2-v1"
        assert active_model.f1 >= 0.92


def test_allow_list_overrides_phishing_ml_and_cache(phase2_client):
    client, _ = phase2_client
    staff_headers = {"X-API-Key": "test-ext-key"}
    admin_headers = {"X-API-Key": "test-admin-key"}
    phishing_url = "http://paypa1-secure-verification.xyz/webapps/mpp/signin"

    # First check hits ML and populates cache with phishing.
    first = client.post("/api/check", headers=staff_headers, json={"url": phishing_url})
    assert first.status_code == 200
    assert first.json()["verdict"] == "phishing"
    assert first.json()["source"] == "ml_model"

    # Adding the domain to Allow List must override even a cached phishing verdict.
    add_allow = client.post(
        "/api/lists",
        headers=admin_headers,
        json={
            "list_type": "allow",
            "match_type": "domain",
            "pattern": "paypa1-secure-verification.xyz",
            "note": "Approved during test",
        },
    )
    assert add_allow.status_code == 201

    second = client.post("/api/check", headers=staff_headers, json={"url": phishing_url})
    assert second.status_code == 200
    data = second.json()
    assert data["verdict"] == "safe"
    assert data["source"] == "allow_list"
    assert data["confidence"] == 1.0
    assert len(data["reasons"]) >= 2


def test_block_list_overrides_safe_url(phase2_client):
    client, _ = phase2_client
    staff_headers = {"X-API-Key": "test-ext-key"}
    admin_headers = {"X-API-Key": "test-admin-key"}
    safe_url = "https://docs.python.org/3/library/json.html"

    add_block = client.post(
        "/api/lists",
        headers=admin_headers,
        json={
            "list_type": "block",
            "match_type": "url",
            "pattern": safe_url,
            "note": "Blocked for test",
        },
    )
    assert add_block.status_code == 201

    resp = client.post("/api/check", headers=staff_headers, json={"url": safe_url})
    assert resp.status_code == 200
    data = resp.json()
    assert data["verdict"] == "phishing"
    assert data["source"] == "block_list"
    assert data["confidence"] == 1.0
    assert len(data["reasons"]) >= 2


def test_verdict_cache_hit_and_audit_log(phase2_client):
    client, app = phase2_client
    staff_headers = {"X-API-Key": "test-ext-key"}
    target_url = "https://docs.python.org/3/library/pathlib.html"

    first = client.post(
        "/api/check",
        headers=staff_headers,
        json={"url": target_url, "user_id": "alex@company.com"},
    )
    assert first.status_code == 200
    first_data = first.json()
    assert first_data["source"] == "ml_model"

    second = client.post(
        "/api/check",
        headers=staff_headers,
        json={"url": target_url, "user_id": "priya@company.com"},
    )
    assert second.status_code == 200
    second_data = second.json()
    assert second_data["source"] == "cache"
    assert second_data["verdict"] == first_data["verdict"]
    assert second_data["verdict_id"] != first_data["verdict_id"]

    with app.state.session_factory() as db:
        count = db.scalar(select(func.count(VerdictRecord.verdict_id)))
        assert count == 2


def test_lists_auth_duplicate_and_delete(phase2_client):
    client, _ = phase2_client
    staff_headers = {"X-API-Key": "test-ext-key"}
    admin_headers = {"X-API-Key": "test-admin-key"}

    assert client.get("/api/lists").status_code == 401
    assert client.get("/api/lists", headers=staff_headers).status_code == 403
    assert (
        client.post(
            "/api/lists",
            headers=staff_headers,
            json={"list_type": "allow", "match_type": "domain", "pattern": "example.org"},
        ).status_code
        == 403
    )

    created = client.post(
        "/api/lists",
        headers=admin_headers,
        json={"list_type": "allow", "match_type": "domain", "pattern": "Example.ORG"},
    )
    assert created.status_code == 201
    entry_id = created.json()["id"]
    assert created.json()["pattern"] == "example.org"

    # Posting an opposite-list rule replaces the existing rule in the same transaction.
    replaced = client.post(
        "/api/lists",
        headers=admin_headers,
        json={"list_type": "block", "match_type": "domain", "pattern": "example.org"},
    )
    assert replaced.status_code == 201
    replaced_body = replaced.json()
    assert replaced_body["list_type"] == "block"
    assert replaced_body["replaced_rule_type"] == "allow"
    new_entry_id = replaced_body["id"]
    assert new_entry_id != entry_id

    example_rules = [
        item for item in client.get("/api/lists", headers=admin_headers).json()
        if item["pattern"] == "example.org"
    ]
    assert len(example_rules) == 1
    assert example_rules[0]["list_type"] == "block"

    # Posting the same list_type again still rejects as a duplicate (409).
    duplicate_same_type = client.post(
        "/api/lists",
        headers=admin_headers,
        json={
            "list_type": "block",
            "match_type": "domain",
            "pattern": "  https://EXAMPLE.org/path  ",
        },
    )
    assert duplicate_same_type.status_code == 409

    # Posting a URL rule under a covering Domain rule of the same list_type must not insert a duplicate row.
    covered = client.post(
        "/api/lists",
        headers=admin_headers,
        json={
            "list_type": "block",
            "match_type": "url",
            "pattern": "https://login.example.org/signin?next=1",
        },
    )
    assert covered.status_code == 200
    covered_body = covered.json()
    assert covered_body["already_covered"] is True
    assert covered_body["match_type"] == "domain"
    assert covered_body["pattern"] == "example.org"

    deleted = client.delete(f"/api/lists/{new_entry_id}", headers=admin_headers)
    assert deleted.status_code == 204
    assert client.delete(f"/api/lists/{new_entry_id}", headers=admin_headers).status_code == 404
    assert client.delete("/api/lists/not-a-valid-uuid", headers=admin_headers).status_code == 422


def test_lists_ordered_newest_first_with_id_tiebreaker(phase2_client):
    client, app = phase2_client
    admin_headers = {"X-API-Key": "test-admin-key"}

    shared_ts = datetime(2030, 1, 1, 12, 0, 0, tzinfo=timezone.utc)
    newer_ts = shared_ts + timedelta(minutes=5)

    with app.state.session_factory() as db:
        db.add_all(
            [
                ListEntryRecord(
                    id="00000000-0000-0000-0000-000000000001",
                    list_type="allow",
                    match_type="domain",
                    pattern="tie-older-id.example",
                    note="",
                    created_by="admin",
                    created_at=shared_ts,
                ),
                ListEntryRecord(
                    id="ffffffff-ffff-ffff-ffff-ffffffffffff",
                    list_type="block",
                    match_type="domain",
                    pattern="tie-higher-id.example",
                    note="",
                    created_by="admin",
                    created_at=shared_ts,
                ),
                ListEntryRecord(
                    id="11111111-1111-1111-1111-111111111111",
                    list_type="allow",
                    match_type="domain",
                    pattern="newest-entry.example",
                    note="",
                    created_by="admin",
                    created_at=newer_ts,
                ),
            ]
        )
        db.commit()

    resp = client.get("/api/lists", headers=admin_headers)
    assert resp.status_code == 200
    patterns = [item["pattern"] for item in resp.json()]
    assert patterns[:3] == [
        "newest-entry.example",
        "tie-higher-id.example",
        "tie-older-id.example",
    ]


def test_list_cache_ttl_and_invalidation(phase2_client, monkeypatch):
    client, _ = phase2_client
    staff_headers = {"X-API-Key": "test-ext-key"}
    admin_headers = {"X-API-Key": "test-admin-key"}

    from app.services import verdict_service

    verdict_service.clear_list_cache()
    fetch_calls = 0
    original_get_cached = verdict_service._get_cached_list_entries

    def counting_get_cached(db):
        nonlocal fetch_calls
        before = dict(verdict_service._list_cache)
        result = original_get_cached(db)
        if id(db.get_bind()) not in before:
            fetch_calls += 1
        return result

    monkeypatch.setattr(verdict_service, "_get_cached_list_entries", counting_get_cached)

    # Two /api/check requests within 20s only load ListEntryRecord from DB once.
    r1 = client.post("/api/check", headers=staff_headers, json={"url": "https://github.com/a"})
    r2 = client.post("/api/check", headers=staff_headers, json={"url": "https://github.com/b"})
    assert r1.status_code == 200
    assert r2.status_code == 200
    assert fetch_calls == 1

    # Adding a rule clears the cache so the next /api/check enforces it immediately.
    added = client.post(
        "/api/lists",
        headers=admin_headers,
        json={"list_type": "block", "match_type": "domain", "pattern": "newly-blocked.example"},
    )
    assert added.status_code == 201
    entry_id = added.json()["id"]

    blocked = client.post(
        "/api/check",
        headers=staff_headers,
        json={"url": "https://newly-blocked.example/login"},
    )
    assert blocked.status_code == 200
    assert blocked.json()["verdict"] == "phishing"
    assert blocked.json()["source"] == "block_list"
    assert fetch_calls == 2

    # Deleting the rule also clears the cache immediately.
    assert client.delete(f"/api/lists/{entry_id}", headers=admin_headers).status_code == 204
    after_del = client.post(
        "/api/check",
        headers=staff_headers,
        json={"url": "https://newly-blocked.example/login"},
    )
    assert after_del.status_code == 200
    assert after_del.json()["source"] != "block_list"
    assert fetch_calls == 3
