"""Train baseline phishing URL classifier, evaluate held-out test metrics, and export .joblib."""

import argparse
import json
import logging
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import (
    accuracy_score,
    confusion_matrix,
    f1_score,
    precision_score,
    recall_score,
    roc_auc_score,
)
from sklearn.model_selection import StratifiedShuffleSplit

from app.config import PROJECT_ROOT
from app.ml.features import FEATURE_NAMES, analyze_url
from ml_pipeline.load_data import DEFAULT_OUTPUT_PATH, build_dataset

logger = logging.getLogger(__name__)

DEFAULT_MODEL_PATH = PROJECT_ROOT / "models" / "phishing_model.joblib"
DEFAULT_METRICS_PATH = PROJECT_ROOT / "models" / "phishing_model_metrics.json"


def featurize_dataframe(df: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
    """Extract numeric feature matrix X and binary label vector y from a URL DataFrame."""
    feature_rows: list[list[float]] = []
    labels: list[int] = []
    for row in df.itertuples(index=False):
        analysis = analyze_url(str(row.normalized_url))
        feature_rows.append(analysis.to_vector())
        labels.append(int(row.label))

    return np.asarray(feature_rows, dtype=np.float64), np.asarray(labels, dtype=np.int64)


def train_and_evaluate(
    df: pd.DataFrame,
    *,
    model_path: Path = DEFAULT_MODEL_PATH,
    metrics_path: Path = DEFAULT_METRICS_PATH,
    version: str | None = None,
    test_size: float = 0.2,
    random_state: int = 42,
) -> dict[str, Any]:
    """Train RandomForest model on URL features, evaluate on test split, and save artifacts."""
    if df["label"].nunique() < 2:
        raise ValueError("Dataset must contain both phishing (1) and benign (0) samples.")

    X, y = featurize_dataframe(df)
    splitter = StratifiedShuffleSplit(n_splits=1, test_size=test_size, random_state=random_state)
    train_idx, test_idx = next(splitter.split(X, y))

    X_train, X_test = X[train_idx], X[test_idx]
    y_train, y_test = y[train_idx], y[test_idx]

    clf = RandomForestClassifier(
        n_estimators=200,
        max_depth=16,
        min_samples_leaf=2,
        class_weight="balanced",
        random_state=random_state,
        n_jobs=-1,
    )
    clf.fit(X_train, y_train)

    y_prob = clf.predict_proba(X_test)[:, 1]
    y_pred = (y_prob >= 0.50).astype(int)

    cm = confusion_matrix(y_test, y_pred, labels=[0, 1]).tolist()
    metrics: dict[str, Any] = {
        "precision": round(float(precision_score(y_test, y_pred, zero_division=0)), 4),
        "recall": round(float(recall_score(y_test, y_pred, zero_division=0)), 4),
        "f1": round(float(f1_score(y_test, y_pred, zero_division=0)), 4),
        "accuracy": round(float(accuracy_score(y_test, y_pred)), 4),
        "roc_auc": round(float(roc_auc_score(y_test, y_prob)), 4),
        "confusion_matrix": cm,
        "train_samples": int(len(train_idx)),
        "test_samples": int(len(test_idx)),
    }

    trained_at = datetime.now(timezone.utc).isoformat()
    resolved_version = version or f"v1.0.0-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}"

    dataset_summary = {
        "total_samples": int(len(df)),
        "phishing_samples": int((df["label"] == 1).sum()),
        "benign_samples": int((df["label"] == 0).sum()),
        "sources": {str(k): int(v) for k, v in df["source"].value_counts().items()},
    }

    artifact = {
        "model": clf,
        "feature_names": list(FEATURE_NAMES),
        "version": resolved_version,
        "algorithm": "RandomForestClassifier",
        "threshold": 0.50,
        "trained_at": trained_at,
    }

    model_path.parent.mkdir(parents=True, exist_ok=True)
    metrics_path.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(artifact, model_path)

    report = {
        "version": resolved_version,
        "algorithm": "RandomForestClassifier",
        "trained_at": trained_at,
        "model_path": str(model_path),
        "metrics": metrics,
        "dataset_summary": dataset_summary,
    }
    metrics_path.write_text(json.dumps(report, indent=2), encoding="utf-8")

    logger.info(
        "Trained %s: F1=%.4f Precision=%.4f Recall=%.4f",
        resolved_version,
        metrics["f1"],
        metrics["precision"],
        metrics["recall"],
    )
    return report


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    parser = argparse.ArgumentParser(description="Train Sentinel baseline phishing model.")
    parser.add_argument(
        "--sample",
        action="store_true",
        help="Train using offline sample snapshot in data/sample/.",
    )
    parser.add_argument(
        "--dataset",
        type=Path,
        default=None,
        help="Optional pre-built dataset CSV; by default builds fresh from data/raw/ (or data/sample/).",
    )
    parser.add_argument("--model-out", type=Path, default=DEFAULT_MODEL_PATH)
    parser.add_argument("--metrics-out", type=Path, default=DEFAULT_METRICS_PATH)
    parser.add_argument("--version", type=str, default=None)
    parser.add_argument("--max-benign", type=int, default=None)
    args = parser.parse_args()

    if args.dataset is not None:
        df = pd.read_csv(args.dataset)
    else:
        df = build_dataset(use_sample=args.sample, max_benign=args.max_benign)
        DEFAULT_OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
        df.to_csv(DEFAULT_OUTPUT_PATH, index=False)

    report = train_and_evaluate(
        df,
        model_path=args.model_out,
        metrics_path=args.metrics_out,
        version=args.version,
    )
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
