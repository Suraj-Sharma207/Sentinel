"""Unit and integration tests for Day 4 live feed fetcher and retraining CLI."""

import io
import json
import zipfile
from pathlib import Path

from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.config import Settings
from app.db.models import Base, ModelVersionRecord, ReportRecord
from ml_pipeline.fetch_feeds import fetch_all_feeds
from ml_pipeline.load_data import build_dataset
from ml_pipeline.retrain import run_retrain, suggest_next_version
from ml_pipeline.train import train_and_evaluate


def _make_tranco_zip(domains: list[str]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        csv_body = "\n".join(f"{idx},{dom}" for idx, dom in enumerate(domains, start=1))
        zf.writestr("top-1m.csv", csv_body)
    return buf.getvalue()


def test_fetch_feeds_writes_valid_files_and_preserves_existing_on_failure(tmp_path: Path):
    raw_dir = tmp_path / "raw"
    raw_dir.mkdir()
    existing_pt = raw_dir / "verified_online.csv"
    existing_pt.write_text("phish_id,url,verified,online\n1,http://old.example/a,yes,yes\n", encoding="utf-8")

    tranco_zip = _make_tranco_zip(["google.com", "github.com", "python.org"])

    def fake_downloader(url: str, timeout: int) -> bytes:
        if "openphish" in url:
            return b"http://bad-login.xyz/auth\nhttps://fake-paypal.top/signin\n"
        if "phishtank" in url:
            return b"<!DOCTYPE html><html><body>Rate limited</body></html>"
        if "tranco" in url:
            return tranco_zip
        raise AssertionError(f"Unexpected URL: {url}")

    results = fetch_all_feeds(raw_dir=raw_dir, downloader=fake_downloader)
    by_name = {res.name: res for res in results}

    assert by_name["openphish"].success is True
    assert by_name["openphish"].record_count == 2
    assert (raw_dir / "feed.txt").exists()

    assert by_name["phishtank"].success is False
    assert "HTML page" in (by_name["phishtank"].error or "")
    # Existing verified_online.csv must remain intact after validation failure.
    assert "http://old.example/a" in existing_pt.read_text(encoding="utf-8")

    assert by_name["tranco"].success is True
    assert by_name["tranco"].record_count == 3
    assert (raw_dir / "top-1m.csv.zip").exists()
    assert (raw_dir / "top-1m.csv").exists()
    assert "github.com" in (raw_dir / "top-1m.csv").read_text(encoding="utf-8")


def test_suggest_next_version_avoids_collisions():
    assert suggest_next_version("v1.0.1") == "v1.0.2"
    assert suggest_next_version("v1.0.1", existing_versions={"v1.0.2", "v1.0.3"}) == "v1.0.4"


def _seed_initial_model_and_db(tmp_path: Path) -> tuple[Settings, Path]:
    db_file = tmp_path / "retrain.db"
    db_url = f"sqlite:///{db_file.as_posix()}"
    model_path = tmp_path / "models" / "phishing_model.joblib"
    metrics_path = tmp_path / "models" / "phishing_model_metrics.json"

    df = build_dataset(use_sample=True)
    initial_report = train_and_evaluate(
        df,
        model_path=model_path,
        metrics_path=metrics_path,
        version="v1.0.1",
    )

    engine = create_engine(db_url, connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=engine)
    session_factory = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    with session_factory() as session:
        session.add(
            ModelVersionRecord(
                version="v1.0.1",
                algorithm="RandomForestClassifier",
                artifact_path=str(model_path),
                f1=initial_report["metrics"]["f1"],
                precision=initial_report["metrics"]["precision"],
                recall=initial_report["metrics"]["recall"],
                accuracy=initial_report["metrics"]["accuracy"],
                roc_auc=initial_report["metrics"]["roc_auc"],
                confusion_matrix=initial_report["metrics"]["confusion_matrix"],
                dataset_summary=initial_report["dataset_summary"],
                is_active=True,
            )
        )
        session.add(
            ReportRecord(
                normalized_url="https://internal-vendor-portal.example/sso",
                reported_by="alex@company.com",
                reason="Legitimate vendor SSO portal",
                status="resolved",
            )
        )
        session.commit()
    engine.dispose()

    settings = Settings(
        _env_file=None,
        database_url=db_url,
        model_path=str(model_path),
        model_metrics_path=str(metrics_path),
    )
    return settings, metrics_path


def test_retrain_shows_metrics_and_respects_rejection(tmp_path: Path, capsys):
    settings, metrics_path = _seed_initial_model_and_db(tmp_path)

    exit_code = run_retrain(
        settings=settings,
        use_sample=True,
        prompt_fn=lambda _msg: "n",
    )
    assert exit_code == 0

    output = capsys.readouterr().out
    assert "Pre-Activation Model Evaluation" in output
    assert "Candidate Version : v1.0.2" in output
    assert "Active Version    : v1.0.1" in output
    assert "Activation cancelled" in output

    active_metrics = json.loads(metrics_path.read_text(encoding="utf-8"))
    assert active_metrics["version"] == "v1.0.1"


def test_retrain_activates_new_version_and_updates_db(tmp_path: Path, capsys):
    settings, metrics_path = _seed_initial_model_and_db(tmp_path)

    exit_code = run_retrain(
        settings=settings,
        use_sample=True,
        include_resolved_reports=True,
        prompt_fn=lambda _msg: "y",
    )
    assert exit_code == 0

    output = capsys.readouterr().out
    assert "Merged 1 resolved false-positive report(s)" in output
    assert "Activated model v1.0.2" in output

    active_metrics = json.loads(metrics_path.read_text(encoding="utf-8"))
    assert active_metrics["version"] == "v1.0.2"
    assert (tmp_path / "models" / "versions" / "v1.0.2" / "phishing_model.joblib").exists()

    engine = create_engine(settings.sqlalchemy_database_url, connect_args={"check_same_thread": False})
    session_factory = sessionmaker(bind=engine)
    with session_factory() as session:
        rows = list(session.scalars(select(ModelVersionRecord)))
        by_ver = {row.version: row for row in rows}
        assert by_ver["v1.0.1"].is_active is False
        assert by_ver["v1.0.2"].is_active is True
    engine.dispose()


def test_retrain_blocks_activation_when_below_min_f1(tmp_path: Path, capsys, monkeypatch):
    settings, metrics_path = _seed_initial_model_and_db(tmp_path)

    def low_f1_train(df, *, model_path, metrics_path, version=None, **_kwargs):
        model_path.parent.mkdir(parents=True, exist_ok=True)
        model_path.write_bytes(b"fake")
        report = {
            "version": version or "v1.0.2",
            "algorithm": "RandomForestClassifier",
            "trained_at": "2026-12-02T00:00:00+00:00",
            "model_path": str(model_path),
            "metrics": {
                "precision": 0.86,
                "recall": 0.84,
                "f1": 0.85,
                "accuracy": 0.85,
                "roc_auc": 0.91,
                "confusion_matrix": [[17, 3], [3, 17]],
                "train_samples": 160,
                "test_samples": 40,
            },
            "dataset_summary": {
                "total_samples": len(df),
                "phishing_samples": int((df["label"] == 1).sum()),
                "benign_samples": int((df["label"] == 0).sum()),
                "sources": {"sample": len(df)},
            },
        }
        metrics_path.parent.mkdir(parents=True, exist_ok=True)
        metrics_path.write_text(json.dumps(report), encoding="utf-8")
        return report

    monkeypatch.setattr("ml_pipeline.retrain.train_and_evaluate", low_f1_train)

    exit_code = run_retrain(
        settings=settings,
        use_sample=True,
        min_f1=0.90,
        yes=True,
    )
    assert exit_code == 1
    assert "below minimum threshold" in capsys.readouterr().out
    assert json.loads(metrics_path.read_text(encoding="utf-8"))["version"] == "v1.0.1"
