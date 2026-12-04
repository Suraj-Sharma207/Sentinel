"""Tests for model training F1 target and SHAP plain-English explanations."""

from pathlib import Path

from app.ml.explainer import ShapUrlExplainer
from app.ml.features import FEATURE_NAMES, analyze_url
from app.ml.predictor import PhishingPredictor
from ml_pipeline.load_data import build_dataset
from ml_pipeline.train import train_and_evaluate


_JARGON_TERMS = (
    "punycode",
    "shannon",
    "entropy",
    "tld",
    "unencrypted",
    "website host",
    "edit distance",
    "obscure",
    "subdomain",
)


def _assert_friendly_reasons(reasons: list[str]) -> None:
    assert len(reasons) >= 2
    for reason in reasons:
        assert '"' not in reason
        assert not any(feat in reason for feat in FEATURE_NAMES)
        lowered = reason.lower()
        assert not any(term in lowered for term in _JARGON_TERMS)


def test_sample_training_meets_f1_target_and_shap_explains(tmp_path: Path):
    df = build_dataset(use_sample=True)
    model_path = tmp_path / "model.joblib"
    metrics_path = tmp_path / "metrics.json"

    report = train_and_evaluate(
        df,
        model_path=model_path,
        metrics_path=metrics_path,
        version="test-v1",
    )

    assert model_path.exists()
    assert metrics_path.exists()
    assert report["metrics"]["f1"] >= 0.92

    predictor = PhishingPredictor.from_joblib(model_path)

    phish = predictor.predict("http://paypa1-secure-verification.xyz/webapps/mpp/signin")
    assert phish.verdict == "phishing"
    assert phish.confidence >= 0.5
    _assert_friendly_reasons(phish.reasons)

    benign = predictor.predict("https://github.com/fastapi/fastapi")
    assert benign.verdict == "safe"
    assert benign.confidence >= 0.5
    _assert_friendly_reasons(benign.reasons)

    benign_deep = predictor.predict("https://github.com/fastapi/fastapi/issues/100")
    assert benign_deep.verdict == "safe"
    assert benign_deep.confidence >= 0.5
    _assert_friendly_reasons(benign_deep.reasons)


def test_subdomain_reason_excludes_www_and_explains_complex_paths(tmp_path: Path):
    df = build_dataset(use_sample=True)
    model_path = tmp_path / "model.joblib"
    metrics_path = tmp_path / "metrics.json"
    train_and_evaluate(df, model_path=model_path, metrics_path=metrics_path, version="test-v2")
    predictor = PhishingPredictor.from_joblib(model_path)
    explainer: ShapUrlExplainer = predictor.explainer

    yt_analysis = analyze_url("https://www.youtube.com/shorts/rJAF0gSbpC0")
    assert yt_analysis.context["effective_subdomain_count"] == 0
    assert yt_analysis.context["has_complex_path"] is True

    # Even when dot_count_host has positive SHAP, standard www. must not trigger extra-prefix copy.
    sentence, _group = explainer._phishing_sentence(
        "dot_count_host", yt_analysis.features["dot_count_host"], yt_analysis
    )
    assert sentence is None

    # Path-driven url_entropy maps to the link-path explanation.
    path_sentence, path_group = explainer._phishing_sentence(
        "url_entropy", yt_analysis.features["url_entropy"], yt_analysis
    )
    assert path_group == "path"
    assert path_sentence == (
        "The web address contains an unusually long or randomized link path often seen in phishing links."
    )
    _assert_friendly_reasons([path_sentence, "Additional safety fallback sentence for check."])

    iana_analysis = analyze_url("https://iana.org/")
    assert iana_analysis.context["effective_subdomain_count"] == 0
    iana_sentence, _ = explainer._phishing_sentence(
        "dot_count_host", iana_analysis.features["dot_count_host"], iana_analysis
    )
    assert iana_sentence is None

    multi_sub_analysis = analyze_url("https://secure.login.account.evil-verify.com/session")
    assert multi_sub_analysis.context["effective_subdomain_count"] == 3
    sub_sentence, sub_group = explainer._phishing_sentence(
        "subdomain_depth", multi_sub_analysis.features["subdomain_depth"], multi_sub_analysis
    )
    assert sub_group == "subdomains"
    assert sub_sentence == (
        "The web address has too many extra prefixes before the main site name, a common trick to look official."
    )
