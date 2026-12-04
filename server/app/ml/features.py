"""Deterministic URL-only feature extraction shared between training and serving."""

import math
import re
from collections import Counter
from dataclasses import dataclass
from typing import Any

from app.services.url_normalizer import ParsedURL, parse_and_normalize_url

# Canonical feature ordering used by the ML model and SHAP explainer.
FEATURE_NAMES: tuple[str, ...] = (
    "url_length",
    "host_length",
    "path_length",
    "query_length",
    "url_entropy",
    "host_entropy",
    "subdomain_depth",
    "dot_count_host",
    "hyphen_count_host",
    "digit_count_host",
    "digit_ratio_host",
    "special_char_count",
    "has_ip_host",
    "has_punycode",
    "has_at_symbol",
    "has_non_standard_port",
    "is_https",
    "is_high_risk_tld",
    "suspicious_token_count",
    "suspicious_token_in_host",
    "brand_lookalike_match",
    "brand_in_non_official_host",
    "is_tunnel_or_shortener",
    "path_depth",
)

HIGH_RISK_TLDS: frozenset[str] = frozenset(
    {
        "xyz",
        "top",
        "club",
        "icu",
        "buzz",
        "work",
        "click",
        "tk",
        "gq",
        "ml",
        "cf",
        "ga",
        "pw",
        "cfd",
        "sbs",
        "shop",
        "online",
        "bid",
        "rest",
        "cam",
        "cyou",
        "quest",
        "loan",
        "support",
        "ru",
        "info",
        "cn",
        "homes",
        "help",
        "beer",
        "store",
        "one",
        "wtf",
    }
)

SUSPICIOUS_TOKENS: frozenset[str] = frozenset(
    {
        "login",
        "signin",
        "sign-in",
        "verify",
        "verification",
        "secure",
        "security",
        "account",
        "update",
        "confirm",
        "password",
        "auth",
        "oauth",
        "oauth2",
        "billing",
        "wallet",
        "unlock",
        "suspend",
        "suspended",
        "alert",
        "invoice",
        "payroll",
        "quarantine",
        "webscr",
        "mfa",
        "kyc",
        "reauth",
        "recover",
        "checkpoint",
        "validate",
    }
)

# Brand names -> official registrable domains (prevents penalizing genuine brand sites).
BRAND_OFFICIAL_DOMAINS: dict[str, frozenset[str]] = {
    "paypal": frozenset({"paypal.com", "paypal.me"}),
    "microsoft": frozenset({"microsoft.com", "microsoftonline.com", "live.com", "office.com", "outlook.com"}),
    "office365": frozenset({"office.com", "office365.com", "microsoft.com"}),
    "onedrive": frozenset({"onedrive.com", "live.com", "microsoft.com"}),
    "google": frozenset({"google.com", "googleapis.com", "gstatic.com", "youtube.com"}),
    "apple": frozenset({"apple.com", "icloud.com"}),
    "icloud": frozenset({"icloud.com", "apple.com"}),
    "amazon": frozenset({"amazon.com", "amazon.co.uk", "amazon.de", "amazon.in", "aws.amazon.com"}),
    "netflix": frozenset({"netflix.com"}),
    "facebook": frozenset({"facebook.com", "fb.com", "meta.com"}),
    "instagram": frozenset({"instagram.com"}),
    "whatsapp": frozenset({"whatsapp.com"}),
    "chase": frozenset({"chase.com"}),
    "bankofamerica": frozenset({"bankofamerica.com"}),
    "wellsfargo": frozenset({"wellsfargo.com"}),
    "citibank": frozenset({"citibank.com", "citi.com"}),
    "capitalone": frozenset({"capitalone.com"}),
    "americanexpress": frozenset({"americanexpress.com", "amex.com"}),
    "hsbc": frozenset({"hsbc.com", "hsbc.co.uk"}),
    "barclays": frozenset({"barclays.co.uk", "barclays.com"}),
    "santander": frozenset({"santander.com", "santander.co.uk"}),
    "docusign": frozenset({"docusign.com", "docusign.net"}),
    "dropbox": frozenset({"dropbox.com"}),
    "slack": frozenset({"slack.com"}),
    "zoom": frozenset({"zoom.us", "zoom.com"}),
    "github": frozenset({"github.com", "githubusercontent.com"}),
    "linkedin": frozenset({"linkedin.com"}),
    "adobe": frozenset({"adobe.com"}),
    "salesforce": frozenset({"salesforce.com", "force.com"}),
    "atlassian": frozenset({"atlassian.com", "atlassian.net"}),
    "okta": frozenset({"okta.com"}),
    "stripe": frozenset({"stripe.com"}),
    "shopify": frozenset({"shopify.com", "myshopify.com"}),
    "intuit": frozenset({"intuit.com", "quickbooks.com"}),
    "coinbase": frozenset({"coinbase.com"}),
    "binance": frozenset({"binance.com"}),
    "kraken": frozenset({"kraken.com"}),
    "dhl": frozenset({"dhl.com"}),
    "fedex": frozenset({"fedex.com"}),
    "ups": frozenset({"ups.com"}),
    "usps": frozenset({"usps.com"}),
    "yahoo": frozenset({"yahoo.com"}),
    "steamcommunity": frozenset({"steamcommunity.com", "steampowered.com"}),
    "citrix": frozenset({"citrix.com"}),
    "allegro": frozenset({"allegro.pl"}),
}

TUNNEL_AND_SHORTENER_DOMAINS: frozenset[str] = frozenset(
    {
        "ngrok-free.app",
        "ngrok.io",
        "ngrok.app",
        "trycloudflare.com",
        "pages.dev",
        "vercel.app",
        "weeblysite.com",
        "bit.ly",
        "tinyurl.com",
        "t.co",
        "ow.ly",
        "is.gd",
        "cutt.ly",
        "rb.gy",
    }
)

_TOKEN_SPLIT_RE = re.compile(r"[^a-z0-9]+")
_HOMOGLYPH_TABLE = str.maketrans({"0": "o", "1": "l", "3": "e", "4": "a", "5": "s", "7": "t", "9": "g", "$": "s"})
_SPECIAL_CHARS = frozenset("@?=&%_~")


@dataclass(frozen=True, slots=True)
class URLAnalysis:
    """Extracted numeric feature vector plus human-readable context for explanations."""

    parsed: ParsedURL
    features: dict[str, float]
    context: dict[str, Any]

    def to_vector(self) -> list[float]:
        """Return feature values in canonical FEATURE_NAMES order."""
        return [self.features[name] for name in FEATURE_NAMES]


def shannon_entropy(text: str) -> float:
    """Compute Shannon entropy (bits/char) for a string."""
    if not text:
        return 0.0
    length = len(text)
    counts = Counter(text)
    return -sum((count / length) * math.log2(count / length) for count in counts.values())


def levenshtein_distance(a: str, b: str) -> int:
    """Compute Levenshtein edit distance between two short strings."""
    if a == b:
        return 0
    if len(a) < len(b):
        a, b = b, a
    if not b:
        return len(a)

    prev_row = list(range(len(b) + 1))
    for i, char_a in enumerate(a, start=1):
        curr_row = [i]
        for j, char_b in enumerate(b, start=1):
            cost = 0 if char_a == char_b else 1
            curr_row.append(
                min(
                    curr_row[j - 1] + 1,
                    prev_row[j] + 1,
                    prev_row[j - 1] + cost,
                )
            )
        prev_row = curr_row
    return prev_row[-1]


def _normalize_homoglyphs(token: str) -> str:
    """Normalize common leetspeak/homoglyph substitutions used in typosquatting."""
    return token.translate(_HOMOGLYPH_TABLE).replace("rn", "m")


def _detect_brand_spoofing(parsed: ParsedURL) -> tuple[float, float, str | None]:
    """Detect brand lookalike typosquatting or brand names inside non-official domains."""
    if parsed.is_ip:
        # Check if a brand name appears in path for IP-hosted phishing.
        path_tokens = {t for t in _TOKEN_SPLIT_RE.split(parsed.path.lower()) if t}
        for brand in BRAND_OFFICIAL_DOMAINS:
            if len(brand) >= 4 and brand in path_tokens:
                return 0.0, 1.0, brand
        return 0.0, 0.0, None

    reg_domain = parsed.registrable_domain
    host_labels = [lbl for lbl in parsed.host.split(".") if lbl]
    host_tokens = [tok for lbl in host_labels for tok in _TOKEN_SPLIT_RE.split(lbl) if tok]

    lookalike_match = 0.0
    brand_in_non_official = 0.0
    matched_brand: str | None = None

    for brand, official_domains in BRAND_OFFICIAL_DOMAINS.items():
        if reg_domain in official_domains:
            continue

        # Exact brand token embedded anywhere in a non-official host (e.g., paypal-verify.xyz)
        if len(brand) >= 4 and any(brand in tok for tok in host_tokens):
            brand_in_non_official = 1.0
            matched_brand = matched_brand or brand

        # Typosquatting / homoglyph check (skip very short brands <= 3 chars to limit false matches)
        if len(brand) < 4:
            continue

        max_dist = 1 if len(brand) <= 5 else 2
        for tok in host_tokens:
            if len(tok) < 4 or abs(len(tok) - len(brand)) > 2:
                continue
            norm_tok = _normalize_homoglyphs(tok)
            if tok == brand:
                continue
            if norm_tok == brand:
                lookalike_match = 1.0
                matched_brand = matched_brand or brand
                break
            if levenshtein_distance(tok, brand) <= max_dist or levenshtein_distance(norm_tok, brand) <= max_dist:
                lookalike_match = 1.0
                matched_brand = matched_brand or brand
                break

    return lookalike_match, brand_in_non_official, matched_brand


def count_effective_subdomains(parsed: ParsedURL) -> int:
    """Count subdomain labels excluding a leading standard 'www.' prefix."""
    labels = [s for s in parsed.subdomain.split(".") if s] if parsed.subdomain else []
    if labels and labels[0] == "www":
        labels = labels[1:]
    return len(labels)


def assess_path_complexity(parsed: ParsedURL) -> tuple[float, bool, bool]:
    """Return (path_entropy, has_mixed_alnum_path_token, has_complex_path)."""
    path_segments = [seg for seg in parsed.path.split("/") if seg]
    path_body = parsed.path.lstrip("/")
    path_entropy = round(shannon_entropy(path_body), 4) if path_body else 0.0
    has_mixed_alnum_path_token = any(
        len(seg) >= 6
        and any(ch.isdigit() for ch in seg)
        and any(ch.isupper() for ch in seg)
        and any(ch.isalpha() for ch in seg)
        for seg in path_segments
    )
    has_complex_path = (
        len(parsed.path) >= 40
        or len(path_segments) >= 4
        or (len(path_body) >= 8 and path_entropy >= 3.6)
        or has_mixed_alnum_path_token
    )
    return path_entropy, has_mixed_alnum_path_token, has_complex_path


def analyze_url(raw_url: str) -> URLAnalysis:
    """Parse a URL and extract its numeric feature vector plus explanatory metadata."""
    parsed = parse_and_normalize_url(raw_url)
    norm_url = parsed.normalized_url
    host = parsed.host

    host_digits = sum(1 for ch in host if ch.isdigit())
    subdomain_labels = [s for s in parsed.subdomain.split(".") if s] if parsed.subdomain else []
    subdomain_depth = len(subdomain_labels)
    effective_subdomain_count = count_effective_subdomains(parsed)
    path_segments = [seg for seg in parsed.path.split("/") if seg]
    path_entropy, has_mixed_alnum_path_token, has_complex_path = assess_path_complexity(parsed)

    host_tokens = [t for t in _TOKEN_SPLIT_RE.split(host) if t]
    path_query_tokens = [
        t for t in _TOKEN_SPLIT_RE.split(f"{parsed.path} {parsed.query}".lower()) if t
    ]
    all_tokens = host_tokens + path_query_tokens

    matched_host_tokens = [t for t in host_tokens if t in SUSPICIOUS_TOKENS]
    matched_all_tokens = [t for t in all_tokens if t in SUSPICIOUS_TOKENS]

    lookalike_match, brand_in_non_official, matched_brand = _detect_brand_spoofing(parsed)
    is_high_risk_tld = 1.0 if parsed.suffix in HIGH_RISK_TLDS else 0.0
    is_tunnel_or_shortener = 1.0 if parsed.registrable_domain in TUNNEL_AND_SHORTENER_DOMAINS else 0.0

    features: dict[str, float] = {
        "url_length": float(len(norm_url)),
        "host_length": float(len(host)),
        "path_length": float(len(parsed.path)),
        "query_length": float(len(parsed.query)),
        "url_entropy": round(shannon_entropy(norm_url), 4),
        "host_entropy": round(shannon_entropy(host), 4),
        "subdomain_depth": float(subdomain_depth),
        "dot_count_host": float(host.count(".")),
        "hyphen_count_host": float(host.count("-")),
        "digit_count_host": float(host_digits),
        "digit_ratio_host": round(host_digits / max(len(host), 1), 4),
        "special_char_count": float(sum(1 for ch in norm_url if ch in _SPECIAL_CHARS)),
        "has_ip_host": 1.0 if parsed.is_ip else 0.0,
        "has_punycode": 1.0 if "xn--" in host else 0.0,
        "has_at_symbol": 1.0 if parsed.has_userinfo else 0.0,
        "has_non_standard_port": 1.0 if parsed.port is not None else 0.0,
        "is_https": 1.0 if parsed.scheme == "https" else 0.0,
        "is_high_risk_tld": is_high_risk_tld,
        "suspicious_token_count": float(len(set(matched_all_tokens))),
        "suspicious_token_in_host": float(len(set(matched_host_tokens))),
        "brand_lookalike_match": lookalike_match,
        "brand_in_non_official_host": brand_in_non_official,
        "is_tunnel_or_shortener": is_tunnel_or_shortener,
        "path_depth": float(len(path_segments)),
    }

    context: dict[str, Any] = {
        "matched_brand": matched_brand,
        "matched_suspicious_tokens": sorted(set(matched_all_tokens)),
        "matched_host_tokens": sorted(set(matched_host_tokens)),
        "tld": parsed.suffix,
        "host": parsed.host,
        "registrable_domain": parsed.registrable_domain,
        "effective_subdomain_count": effective_subdomain_count,
        "path_entropy": path_entropy,
        "has_mixed_alnum_path_token": has_mixed_alnum_path_token,
        "has_complex_path": has_complex_path,
    }

    return URLAnalysis(parsed=parsed, features=features, context=context)


def extract_features(raw_url: str) -> dict[str, float]:
    """Convenience helper returning only the numeric feature mapping."""
    return analyze_url(raw_url).features
