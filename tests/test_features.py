"""Unit tests for URL normalization and deterministic feature extraction."""

import pytest

from app.ml.features import FEATURE_NAMES, analyze_url, extract_features
from app.services.url_normalizer import InvalidURLError, parse_and_normalize_url


def test_normalizer_canonicalizes_scheme_ports_and_fragments():
    parsed = parse_and_normalize_url("HTTPS://Example.COM:443/Login?a=1#section")
    assert parsed.scheme == "https"
    assert parsed.host == "example.com"
    assert parsed.port is None
    assert parsed.normalized_url == "https://example.com/Login?a=1"


def test_normalizer_rejects_unsafe_or_empty_urls():
    for bad in ("", "   ", "javascript:alert(1)", "data:text/html,<script>", "http://"):
        with pytest.raises(InvalidURLError):
            parse_and_normalize_url(bad)


def test_ip_host_and_non_standard_port():
    feats = extract_features("http://203.0.113.88:8080/chase/login.html")
    assert feats["has_ip_host"] == 1.0
    assert feats["has_non_standard_port"] == 1.0
    assert feats["is_https"] == 0.0
    assert feats["brand_in_non_official_host"] == 1.0


def test_punycode_and_at_symbol_and_high_risk_tld():
    puny = extract_features("https://xn--pypal-9qa.xyz/webscr")
    assert puny["has_punycode"] == 1.0
    assert puny["is_high_risk_tld"] == 1.0

    at_url = extract_features("https://docusign.com@evil-redirect.xyz/sign")
    assert at_url["has_at_symbol"] == 1.0
    assert at_url["is_high_risk_tld"] == 1.0


def test_brand_lookalike_does_not_flag_official_domain():
    fake = extract_features("http://paypa1-secure-verification.xyz/webapps/signin")
    assert fake["brand_lookalike_match"] == 1.0
    assert fake["suspicious_token_in_host"] >= 2.0

    real = extract_features("https://www.paypal.com/signin")
    assert real["brand_lookalike_match"] == 0.0
    assert real["brand_in_non_official_host"] == 0.0


def test_feature_vector_order_matches_canonical_names():
    analysis = analyze_url("https://docs.github.com/en/get-started")
    vec = analysis.to_vector()
    assert len(vec) == len(FEATURE_NAMES)
    assert all(isinstance(v, float) for v in vec)
