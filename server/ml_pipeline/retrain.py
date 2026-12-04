"""Interactive model retraining CLI showing evaluation metrics before activation."""

import argparse
import json
import logging
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pandas as pd
from sqlalchemy import select, update
from sqlalchemy.exc import SQLAlchemyError

from app.config import PROJECT_ROOT, Settings, get_settings
from app.db.models import Base, ListEntryRecord, ModelVersionRecord, ReportRecord
from app.db.session import build_engine, create_session_factory
from app.services.url_normalizer import InvalidURLError, parse_and_normalize_url
from ml_pipeline.fetch_feeds import fetch_all_feeds
from ml_pipeline.load_data import DEFAULT_OUTPUT_PATH, DEFAULT_RAW_DIR, build_dataset
from ml_pipeline.train import train_and_evaluate

logger = logging.getLogger(__name__)

_SEMVER_RE = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)$")
_METRIC_KEYS: tuple[str, ...] = ("f1", "precision", "recall", "accuracy", "roc_auc")


def suggest_next_version(current_version: str | None, existing_versions: set[str] | None = None) -> str:
    """Suggest the next semantic patch version (e.g. v1.0.1 -> v1.0.2), avoiding collisions."""
    taken = existing_versions or set()
    highest: tuple[int, int, int] | None = None

    for candidate in [current_version, *taken]:
        if not candidate:
            continue
        match = _SEMVER_RE.match(candidate.strip())
        if match:
            parsed = (int(match.group(1)), int(match.group(2)), int(match.group(3)))
            if highest is None or parsed > highest:
                highest = parsed

    if highest is not None:
        major, minor, patch = highest
        candidate_patch = patch + 1
        while f"v{major}.{minor}.{candidate_patch}" in taken:
            candidate_patch += 1
        return f"v{major}.{minor}.{candidate_patch}"

    timestamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    return f"v1.0.0-{timestamp}"


def load_active_report(settings: Settings) -> dict[str, Any] | None:
    """Load the currently active metrics JSON report if present."""
    metrics_path = settings.resolved_metrics_path
    if not metrics_path.exists():
        return None
    try:
        return json.loads(metrics_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        logger.warning("Could not parse active metrics file %s: %s", metrics_path, exc)
        return None


def _fetch_existing_db_versions(settings: Settings) -> set[str]:
    engine = None
    try:
        engine = build_engine(settings.sqlalchemy_database_url)
        session_factory = create_session_factory(engine)
        with session_factory() as session:
            return set(session.scalars(select(ModelVersionRecord.version)))
    except SQLAlchemyError:
        return set()
    finally:
        if engine is not None:
            engine.dispose()


def _merge_verified_feedback(
    df: pd.DataFrame, settings: Settings
) -> tuple[pd.DataFrame, int, int]:
    """Incorporate resolved false-positive reports (Safe=0) and URL list rules (Safe=0/Phishing=1)."""
    engine = None
    resolved_urls: list[str] = []
    list_rules: list[tuple[str, str]] = []
    try:
        engine = build_engine(settings.sqlalchemy_database_url)
        session_factory = create_session_factory(engine)
        with session_factory() as session:
            resolved_urls = list(
                session.scalars(
                    select(ReportRecord.normalized_url).where(ReportRecord.status == "resolved")
                )
            )
            list_rules = [
                (str(row.list_type), str(row.pattern))
                for row in session.execute(
                    select(ListEntryRecord.list_type, ListEntryRecord.pattern).where(
                        ListEntryRecord.match_type == "url"
                    )
                )
            ]
    except SQLAlchemyError as exc:
        logger.warning("Skipping verified feedback lookup (database unavailable): %s", exc)
        return df, 0, 0
    finally:
        if engine is not None:
            engine.dispose()

    if not resolved_urls and not list_rules:
        return df, 0, 0

    rows_by_norm: dict[str, dict[str, Any]] = {
        str(row["normalized_url"]): dict(row) for row in df.to_dict(orient="records")
    }
    report_count = 0
    for raw_url in resolved_urls:
        try:
            parsed = parse_and_normalize_url(raw_url)
        except InvalidURLError:
            continue
        rows_by_norm[parsed.normalized_url] = {
            "url": parsed.original_url,
            "normalized_url": parsed.normalized_url,
            "registrable_domain": parsed.registrable_domain,
            "label": 0,
            "source": "resolved_report",
        }
        report_count += 1

    list_count = 0
    for list_type, raw_pattern in list_rules:
        if list_type not in {"allow", "block"}:
            continue
        try:
            parsed = parse_and_normalize_url(raw_pattern)
        except InvalidURLError:
            continue
        rows_by_norm[parsed.normalized_url] = {
            "url": parsed.original_url,
            "normalized_url": parsed.normalized_url,
            "registrable_domain": parsed.registrable_domain,
            "label": 0 if list_type == "allow" else 1,
            "source": f"{list_type}_list",
        }
        list_count += 1

    return pd.DataFrame(rows_by_norm.values()), report_count, list_count


def _merge_resolved_reports(df: pd.DataFrame, settings: Settings) -> tuple[pd.DataFrame, int]:
    """Incorporate resolved false-positive reports (and URL list rules) from DB."""
    merged_df, report_count, _ = _merge_verified_feedback(df, settings)
    return merged_df, report_count


def format_comparison_report(
    candidate_report: dict[str, Any],
    active_report: dict[str, Any] | None,
) -> str:
    """Format a human-readable pre-activation metrics comparison table."""
    cand_metrics = candidate_report["metrics"]
    active_metrics = (active_report or {}).get("metrics") or {}
    active_version = (active_report or {}).get("version") or "none"

    lines = [
        "",
        "=== Pre-Activation Model Evaluation ===",
        f"Candidate Version : {candidate_report['version']}",
        f"Active Version    : {active_version}",
        f"Algorithm         : {candidate_report['algorithm']}",
        (
            "Dataset           : "
            f"{candidate_report['dataset_summary']['total_samples']:,} total "
            f"({candidate_report['dataset_summary']['phishing_samples']:,} phishing, "
            f"{candidate_report['dataset_summary']['benign_samples']:,} benign)"
        ),
        (
            f"Split             : {cand_metrics['train_samples']:,} train / "
            f"{cand_metrics['test_samples']:,} test"
        ),
        "",
        f"{'Metric':<12} {'Active':>10} {'Candidate':>10} {'Delta':>10}",
        "-" * 46,
    ]

    for key in _METRIC_KEYS:
        cand_val = float(cand_metrics[key])
        if key in active_metrics:
            act_val = float(active_metrics[key])
            delta = cand_val - act_val
            lines.append(f"{key:<12} {act_val:>10.4f} {cand_val:>10.4f} {delta:>+10.4f}")
        else:
            lines.append(f"{key:<12} {'—':>10} {cand_val:>10.4f} {'—':>10}")

    cm = cand_metrics.get("confusion_matrix") or [[0, 0], [0, 0]]
    lines.extend(
        [
            "",
            f"Confusion Matrix  : TN={cm[0][0]:,}  FP={cm[0][1]:,}  FN={cm[1][0]:,}  TP={cm[1][1]:,}",
            "=" * 46,
        ]
    )
    return "\n".join(lines)


def register_model_in_db(
    settings: Settings,
    report: dict[str, Any],
    *,
    artifact_path: Path,
    activate: bool = True,
) -> bool:
    """Insert or update a ModelVersionRecord in the database."""
    engine = None
    try:
        engine = build_engine(settings.sqlalchemy_database_url)
        Base.metadata.create_all(bind=engine)
        session_factory = create_session_factory(engine)
        metrics = report["metrics"]
        with session_factory() as session:
            if activate:
                session.execute(update(ModelVersionRecord).values(is_active=False))

            existing = session.scalar(
                select(ModelVersionRecord).where(ModelVersionRecord.version == report["version"])
            )
            if existing is not None:
                existing.algorithm = str(report["algorithm"])
                existing.artifact_path = str(artifact_path)
                existing.f1 = float(metrics["f1"])
                existing.precision = float(metrics["precision"])
                existing.recall = float(metrics["recall"])
                existing.accuracy = float(metrics["accuracy"])
                existing.roc_auc = float(metrics["roc_auc"])
                existing.confusion_matrix = metrics.get("confusion_matrix")
                existing.dataset_summary = report.get("dataset_summary")
                existing.is_active = activate
            else:
                session.add(
                    ModelVersionRecord(
                        version=str(report["version"]),
                        algorithm=str(report["algorithm"]),
                        artifact_path=str(artifact_path),
                        f1=float(metrics["f1"]),
                        precision=float(metrics["precision"]) if "precision" in metrics else 0.0,
                        recall=float(metrics["recall"]),
                        accuracy=float(metrics["accuracy"]),
                        roc_auc=float(metrics["roc_auc"]),
                        confusion_matrix=metrics.get("confusion_matrix"),
                        dataset_summary=report.get("dataset_summary"),
                        is_active=activate,
                    )
                )
            session.commit()
        return True
    except SQLAlchemyError as exc:
        logger.warning("Could not register model %s in database: %s", report["version"], exc)
        return False
    finally:
        if engine is not None:
            engine.dispose()


def _archive_candidate_artifacts(
    candidate_model_path: Path,
    report: dict[str, Any],
    *,
    settings: Settings,
    recorded_model_path: Path | None = None,
) -> tuple[Path, dict[str, Any], str]:
    """Copy staged model into models/versions/<version>/ and remove staging directory."""
    versioned_dir = settings.resolved_model_path.parent / "versions" / str(report["version"])
    versioned_dir.mkdir(parents=True, exist_ok=True)
    versioned_model_path = versioned_dir / "phishing_model.joblib"
    shutil.copy2(candidate_model_path, versioned_model_path)

    archived_report = dict(report)
    archived_report["model_path"] = str(recorded_model_path or versioned_model_path)
    metrics_json = json.dumps(archived_report, indent=2)
    (versioned_dir / "phishing_model_metrics.json").write_text(metrics_json, encoding="utf-8")

    if candidate_model_path.parent.exists():
        shutil.rmtree(candidate_model_path.parent, ignore_errors=True)

    return versioned_model_path, archived_report, metrics_json


def register_candidate(
    candidate_model_path: Path,
    report: dict[str, Any],
    *,
    settings: Settings,
) -> dict[str, Any]:
    """Store candidate artifacts under versions/<version>/ and register with is_active=False."""
    versioned_model_path, candidate_report, _ = _archive_candidate_artifacts(
        candidate_model_path,
        report,
        settings=settings,
    )
    db_registered = register_model_in_db(
        settings,
        candidate_report,
        artifact_path=versioned_model_path,
        activate=False,
    )
    candidate_report["db_registered"] = db_registered
    return candidate_report


def activate_candidate(
    candidate_model_path: Path,
    candidate_metrics_path: Path,
    report: dict[str, Any],
    *,
    settings: Settings,
) -> dict[str, Any]:
    """Promote candidate model artifacts to active paths and register as active in DB."""
    active_model_path = settings.resolved_model_path
    active_metrics_path = settings.resolved_metrics_path
    active_model_path.parent.mkdir(parents=True, exist_ok=True)
    active_metrics_path.parent.mkdir(parents=True, exist_ok=True)

    shutil.copy2(candidate_model_path, active_model_path)
    _, activated_report, metrics_json = _archive_candidate_artifacts(
        candidate_model_path,
        report,
        settings=settings,
        recorded_model_path=active_model_path,
    )
    active_metrics_path.write_text(metrics_json, encoding="utf-8")

    db_registered = register_model_in_db(
        settings,
        activated_report,
        artifact_path=active_model_path,
        activate=True,
    )
    activated_report["db_registered"] = db_registered
    return activated_report


def _emit_stage(progress: int, label: str) -> None:
    """Emit structured progress marker for live background job tracking."""
    print(f"[STAGE:{progress}] {label}", flush=True)


def run_retrain(
    *,
    settings: Settings,
    fetch_feeds_first: bool = False,
    use_sample: bool = False,
    raw_dir: Path = DEFAULT_RAW_DIR,
    dataset_path: Path | None = None,
    max_benign: int | None = None,
    include_resolved_reports: bool = False,
    version: str | None = None,
    min_f1: float = 0.90,
    yes: bool = False,
    dry_run: bool = False,
    force: bool = False,
    register_candidate_only: bool = False,
    prompt_fn: Any = input,
) -> int:
    """Execute feed refresh (optional), candidate training, pre-activation review, and promotion."""
    _emit_stage(15, "Loading dataset")
    if fetch_feeds_first and not use_sample and dataset_path is None:
        print("Fetching latest threat-intel and top-domain feeds...")
        feed_results = fetch_all_feeds(raw_dir=raw_dir)
        for item in feed_results:
            status = "OK" if item.success else f"SKIPPED ({item.error})"
            print(f"  - {item.name}: {status}")
        if not any(item.success for item in feed_results):
            print("All live feed downloads failed; falling back to existing files in data/raw/.")

    if dataset_path is not None:
        df = pd.read_csv(dataset_path)
    else:
        df = build_dataset(use_sample=use_sample, raw_dir=raw_dir, max_benign=max_benign)
        if not use_sample:
            DEFAULT_OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
            df.to_csv(DEFAULT_OUTPUT_PATH, index=False)

    if include_resolved_reports:
        _emit_stage(30, "Merging feedback")
        df, report_count, list_count = _merge_verified_feedback(df, settings)
        if report_count > 0:
            print(f"Merged {report_count} resolved false-positive report(s) as benign samples.")
        if list_count > 0:
            print(f"Merged {list_count} URL list rule(s) from allow/block lists.")

    active_report = load_active_report(settings)
    existing_versions = _fetch_existing_db_versions(settings)
    candidate_version = version or suggest_next_version(
        (active_report or {}).get("version"),
        existing_versions=existing_versions,
    )

    staging_dir = settings.resolved_model_path.parent / "candidates" / candidate_version
    candidate_model_path = staging_dir / "phishing_model.joblib"
    candidate_metrics_path = staging_dir / "phishing_model_metrics.json"

    _emit_stage(50, "Training forest")
    candidate_report = train_and_evaluate(
        df,
        model_path=candidate_model_path,
        metrics_path=candidate_metrics_path,
        version=candidate_version,
    )

    _emit_stage(85, "Validating F1 gate")
    print(format_comparison_report(candidate_report, active_report))

    cand_f1 = float(candidate_report["metrics"]["f1"])
    active_f1 = float((active_report or {}).get("metrics", {}).get("f1", 0.0))

    if cand_f1 < min_f1 and not force:
        print(
            f"Candidate F1 ({cand_f1:.4f}) is below minimum threshold ({min_f1:.4f}). "
            "Active model was NOT changed (pass --force to override)."
        )
        return 1

    if active_report is not None and cand_f1 < active_f1:
        print(
            f"WARNING: Candidate F1 ({cand_f1:.4f}) is lower than current active F1 ({active_f1:.4f})."
        )

    if dry_run:
        print(f"Dry run complete. Candidate kept at {staging_dir}; active model unchanged.")
        return 0

    if register_candidate_only:
        _emit_stage(95, "Registering candidate")
        result = register_candidate(
            candidate_model_path,
            candidate_report,
            settings=settings,
        )
        print(
            f"Registered candidate model {result['version']} -> {result['model_path']} (is_active=False)"
        )
        if not result["db_registered"]:
            print("Warning: Could not reach database to register candidate model.")
            return 1
        return 0

    if not yes:
        answer = str(
            prompt_fn(
                f"Activate model {candidate_version} and update {settings.resolved_model_path}? [y/N]: "
            )
        ).strip()
        if answer.lower() not in {"y", "yes"}:
            print(f"Activation cancelled. Candidate left at {staging_dir}; active model unchanged.")
            return 0

    result = activate_candidate(
        candidate_model_path,
        candidate_metrics_path,
        candidate_report,
        settings=settings,
    )
    print(f"Activated model {result['version']} -> {settings.resolved_model_path}")
    if result["db_registered"]:
        print("Registered new active version in model_versions database table.")
    else:
        print(
            "Warning: Could not reach database now; model_versions will sync on next API startup."
        )
    print("Restart or reload the FastAPI server to serve the newly activated model.")
    return 0


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    parser = argparse.ArgumentParser(
        description="Retrain Sentinel model and inspect metrics before activating."
    )
    parser.add_argument(
        "--fetch-feeds",
        action="store_true",
        help="Download fresh OpenPhish, PhishTank, and Tranco feeds before building the dataset.",
    )
    parser.add_argument(
        "--sample",
        action="store_true",
        help="Retrain against offline sample data in data/sample/ (for quick tests).",
    )
    parser.add_argument(
        "--raw-dir",
        type=Path,
        default=DEFAULT_RAW_DIR,
        help=f"Raw feeds directory (default: {PROJECT_ROOT / 'data' / 'raw'}).",
    )
    parser.add_argument(
        "--dataset",
        type=Path,
        default=None,
        help="Optional pre-built dataset CSV path.",
    )
    parser.add_argument("--max-benign", type=int, default=None)
    parser.add_argument(
        "--include-resolved-reports",
        action="store_true",
        help="Include resolved false-positive reports from the database as benign training samples.",
    )
    parser.add_argument(
        "--version",
        type=str,
        default=None,
        help="Explicit semantic version label (default: auto-increment patch from active version).",
    )
    parser.add_argument(
        "--min-f1",
        type=float,
        default=0.90,
        help="Minimum held-out F1 required before activation (default: 0.90).",
    )
    parser.add_argument(
        "--yes",
        "-y",
        action="store_true",
        help="Activate immediately if metrics pass --min-f1 without interactive prompt.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Evaluate candidate and display metrics without activating.",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Allow activation prompt even if candidate F1 is below --min-f1.",
    )
    parser.add_argument(
        "--register-candidate",
        action="store_true",
        help="Register trained model as an inactive candidate in DB without activating live model.",
    )
    args = parser.parse_args()

    settings = get_settings()
    return run_retrain(
        settings=settings,
        fetch_feeds_first=args.fetch_feeds,
        use_sample=args.sample,
        raw_dir=args.raw_dir,
        dataset_path=args.dataset,
        max_benign=args.max_benign,
        include_resolved_reports=args.include_resolved_reports,
        version=args.version,
        min_f1=args.min_f1,
        yes=args.yes,
        dry_run=args.dry_run,
        force=args.force,
        register_candidate_only=args.register_candidate,
    )


if __name__ == "__main__":
    raise SystemExit(main())
