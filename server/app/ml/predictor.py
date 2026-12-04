"""Model loader and inference wrapper combining scikit-learn prediction + SHAP explanations."""

from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib
import numpy as np

from app.ml.explainer import ShapUrlExplainer
from app.ml.features import FEATURE_NAMES, URLAnalysis, analyze_url


@dataclass(frozen=True, slots=True)
class PredictionResult:
    """Structured output from evaluating a URL with the active ML classifier."""

    analysis: URLAnalysis
    verdict: str
    confidence: float
    reasons: list[str]
    model_version: str
    checked_at: datetime


class PhishingPredictor:
    """Loads a serialized .joblib model bundle and serves predictions + SHAP explanations."""

    def __init__(
        self,
        model: Any,
        *,
        version: str,
        feature_names: tuple[str, ...] = FEATURE_NAMES,
        threshold: float = 0.50,
    ) -> None:
        if tuple(feature_names) != FEATURE_NAMES:
            raise ValueError(
                f"Model feature mismatch: expected {FEATURE_NAMES}, got {tuple(feature_names)}"
            )
        self.model = model
        self.version = version
        self.threshold = threshold
        self.explainer = ShapUrlExplainer(model, feature_names=feature_names)

    @classmethod
    def from_joblib(cls, path: Path, *, threshold: float | None = None) -> "PhishingPredictor":
        """Load predictor bundle from disk."""
        if not path.exists():
            raise FileNotFoundError(f"Model artifact not found at: {path}")

        bundle = joblib.load(path)
        return cls(
            bundle["model"],
            version=str(bundle["version"]),
            feature_names=tuple(bundle.get("feature_names", FEATURE_NAMES)),
            threshold=float(threshold if threshold is not None else bundle.get("threshold", 0.50)),
        )

    def predict(self, raw_url: str) -> PredictionResult:
        """Analyze a URL and return verdict, confidence, and >= 2 plain-English reasons."""
        analysis = analyze_url(raw_url)
        vector = np.asarray([analysis.to_vector()], dtype=np.float64)

        prob_phishing = float(self.model.predict_proba(vector)[0, 1])
        verdict = "phishing" if prob_phishing >= self.threshold else "safe"
        confidence = round(prob_phishing if verdict == "phishing" else (1.0 - prob_phishing), 4)
        reasons = self.explainer.explain(analysis, verdict=verdict, confidence=confidence)

        return PredictionResult(
            analysis=analysis,
            verdict=verdict,
            confidence=confidence,
            reasons=reasons,
            model_version=self.version,
            checked_at=datetime.now(timezone.utc),
        )
