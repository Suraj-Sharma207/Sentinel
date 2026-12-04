"""Translate per-feature SHAP contributions into plain-English explanations."""

from typing import Any

import numpy as np
import shap

from app.ml.features import (
    FEATURE_NAMES,
    URLAnalysis,
    assess_path_complexity,
    count_effective_subdomains,
)


def _extract_positive_class_shap(raw_values: Any, n_features: int) -> np.ndarray:
    """Normalize SHAP output across shap versions into a 1D array for class 1 (phishing)."""
    if isinstance(raw_values, list):
        arr = np.asarray(raw_values[1] if len(raw_values) > 1 else raw_values[0], dtype=np.float64)
    else:
        arr = np.asarray(raw_values, dtype=np.float64)

    if arr.ndim == 3:
        # Shape (n_samples, n_features, n_classes)
        return arr[0, :, 1 if arr.shape[2] > 1 else 0]
    if arr.ndim == 2:
        return arr[0]
    if arr.ndim == 1 and arr.shape[0] == n_features:
        return arr
    raise ValueError(f"Unexpected SHAP values shape: {arr.shape}")


class ShapUrlExplainer:
    """Computes SHAP feature attributions and renders >= 2 plain-English sentences."""

    def __init__(self, model: Any, feature_names: tuple[str, ...] = FEATURE_NAMES) -> None:
        self._feature_names = feature_names
        self._explainer = shap.TreeExplainer(model)

    def explain(
        self,
        analysis: URLAnalysis,
        *,
        verdict: str,
        confidence: float,
    ) -> list[str]:
        """Return at least two plain-English sentences explaining the verdict."""
        vector = np.asarray([analysis.to_vector()], dtype=np.float64)
        raw_shap = self._explainer.shap_values(vector)
        shap_row = _extract_positive_class_shap(raw_shap, len(self._feature_names))

        contributions = [
            (name, float(shap_row[idx]), analysis.features[name])
            for idx, name in enumerate(self._feature_names)
        ]

        if verdict == "phishing":
            # Highest positive SHAP contributions pushing toward phishing.
            ordered = sorted(contributions, key=lambda item: item[1], reverse=True)
            reasons = self._render_phishing_reasons(ordered, analysis, confidence)
        else:
            # Most negative SHAP contributions pushing toward safe.
            ordered = sorted(contributions, key=lambda item: item[1])
            reasons = self._render_safe_reasons(ordered, analysis)

        return reasons

    def _render_phishing_reasons(
        self,
        ordered: list[tuple[str, float, float]],
        analysis: URLAnalysis,
        confidence: float,
    ) -> list[str]:
        reasons: list[str] = []
        seen_groups: set[str] = set()

        for name, shap_val, value in ordered:
            if shap_val <= 0 and len(reasons) >= 2:
                break
            sentence, group = self._phishing_sentence(name, value, analysis)
            if sentence and group not in seen_groups:
                reasons.append(sentence)
                seen_groups.add(group)
            if len(reasons) >= 3:
                break

        fallbacks = [
            f"Overall, this link matches several warning signs of a fake or phishing website ({round(confidence * 100)}% risk score).",
            "Please avoid signing in or entering personal details until your IT team confirms this link is real.",
        ]
        for fallback in fallbacks:
            if len(reasons) >= 2:
                break
            reasons.append(fallback)
        return reasons

    def _render_safe_reasons(
        self,
        ordered: list[tuple[str, float, float]],
        analysis: URLAnalysis,
    ) -> list[str]:
        reasons: list[str] = []
        seen_groups: set[str] = set()

        for name, shap_val, value in ordered:
            if shap_val >= 0 and len(reasons) >= 2:
                break
            sentence, group = self._safe_sentence(name, value, analysis)
            if sentence and group not in seen_groups:
                reasons.append(sentence)
                seen_groups.add(group)
            if len(reasons) >= 3:
                break

        fallbacks = [
            "The web address does not appear to imitate a well-known brand or hide its real destination.",
            "Its web address length and structure look normal compared with everyday safe websites.",
        ]
        for fallback in fallbacks:
            if len(reasons) >= 2:
                break
            reasons.append(fallback)
        return reasons

    def _phishing_sentence(
        self,
        feature_name: str,
        value: float,
        analysis: URLAnalysis,
    ) -> tuple[str | None, str]:
        ctx = analysis.context
        brand = ctx.get("matched_brand")
        tld = ctx.get("tld") or "unknown"
        tokens = ctx.get("matched_suspicious_tokens") or []

        if feature_name == "brand_lookalike_match" and value >= 1:
            brand_label = f" ('{brand}')" if brand else ""
            return (
                f"The web address looks like a well-known brand{brand_label} with altered or misleading spelling.",
                "brand",
            )
        if feature_name == "brand_in_non_official_host" and value >= 1:
            brand_label = f"'{brand}'" if brand else "a well-known company"
            return (
                f"The web address mentions {brand_label}, even though it leads to an unrelated site ('{ctx['registrable_domain']}').",
                "brand",
            )
        if feature_name == "has_ip_host" and value >= 1:
            return (
                "The link goes to a raw number address instead of a real company website name.",
                "ip_host",
            )
        if feature_name == "has_punycode" and value >= 1:
            return (
                "The web address uses hidden special characters that can make a fake site look like a real one.",
                "punycode",
            )
        if feature_name == "has_at_symbol" and value >= 1:
            return (
                "The link includes an '@' symbol, which can disguise where the link actually takes you.",
                "at_symbol",
            )
        if feature_name == "is_high_risk_tld" and value >= 1:
            return (
                f"The web address uses an uncommon website ending ('.{tld}') that is often seen on scam sites.",
                "tld",
            )
        if feature_name in {"suspicious_token_in_host", "suspicious_token_count"} and value >= 1:
            sample_tokens = ", ".join(f"'{t}'" for t in tokens[:3])
            detail = f" ({sample_tokens})" if sample_tokens else ""
            return (
                f"The link uses urgent login or account wording{detail} often meant to rush you into signing in.",
                "tokens",
            )
        if feature_name == "is_https" and value < 1:
            return (
                "The link does not use a secure (HTTPS) connection to protect your information.",
                "https",
            )
        if feature_name == "is_tunnel_or_shortener" and value >= 1:
            return (
                "The link uses a temporary web address or link shortener that hides the real website.",
                "tunnel",
            )
        effective_subdomains = ctx.get("effective_subdomain_count")
        if effective_subdomains is None:
            effective_subdomains = count_effective_subdomains(analysis.parsed)

        has_complex_path = ctx.get("has_complex_path")
        if has_complex_path is None:
            _, _, has_complex_path = assess_path_complexity(analysis.parsed)

        if feature_name in {"subdomain_depth", "dot_count_host"} and int(effective_subdomains) > 1:
            return (
                "The web address has too many extra prefixes before the main site name, a common trick to look official.",
                "subdomains",
            )
        if feature_name in {"hyphen_count_host", "digit_count_host", "digit_ratio_host"} and value >= 2:
            return (
                "The web address contains extra dashes or numbers that legitimate company sites rarely use.",
                "host_chars",
            )
        if feature_name in {"path_length", "path_depth"} and (
            has_complex_path
            or (feature_name == "path_length" and value >= 30)
            or (feature_name == "path_depth" and value >= 3)
        ):
            return (
                "The web address contains an unusually long or randomized link path often seen in phishing links.",
                "path",
            )
        if feature_name == "url_entropy":
            host_entropy = analysis.features.get("host_entropy", 0.0)
            if has_complex_path and host_entropy < 3.8:
                return (
                    "The web address contains an unusually long or randomized link path often seen in phishing links.",
                    "path",
                )
            if value >= 4.4:
                return (
                    "The web address contains unusual random characters typical of temporary scam links.",
                    "entropy",
                )
            if has_complex_path:
                return (
                    "The web address contains an unusually long or randomized link path often seen in phishing links.",
                    "path",
                )
        if feature_name == "host_entropy" and value >= 3.8:
            return (
                "The web address contains unusual random characters typical of temporary scam links.",
                "entropy",
            )
        if (feature_name == "url_length" and value >= 75) or (
            feature_name == "host_length" and value >= 28
        ):
            return (
                "The web address is unusually long, which can hide where the link actually sends you.",
                "length",
            )
        if feature_name == "has_non_standard_port" and value >= 1:
            return (
                "The link connects through an unusual web port instead of standard website settings.",
                "port",
            )
        return None, feature_name

    def _safe_sentence(
        self,
        feature_name: str,
        value: float,
        analysis: URLAnalysis,
    ) -> tuple[str | None, str]:
        if feature_name == "is_https" and value >= 1:
            return "The link uses a secure (HTTPS) connection.", "https"
        if feature_name in {"brand_lookalike_match", "brand_in_non_official_host"} and value == 0:
            return (
                f"The site '{analysis.context['registrable_domain']}' does not appear to imitate another company's name.",
                "brand",
            )
        if feature_name == "is_high_risk_tld" and value == 0:
            tld = analysis.context.get("tld") or "standard"
            return (
                f"The web address uses a common website ending ('.{tld}') with no scam-site warning signs.",
                "tld",
            )
        if feature_name in {"suspicious_token_in_host", "suspicious_token_count"} and value == 0:
            return (
                "The web address does not contain urgent login, password, or account-alert wording.",
                "tokens",
            )
        if feature_name == "has_ip_host" and value == 0:
            return (
                "The link points to a normal website name rather than a raw number address.",
                "ip_host",
            )
        if feature_name in {"subdomain_depth", "hyphen_count_host"} and value <= 1:
            return (
                "The web address is short and clean without extra dashes or misleading prefixes.",
                "structure",
            )
        return None, feature_name
