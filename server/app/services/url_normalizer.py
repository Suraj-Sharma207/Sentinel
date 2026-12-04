"""Canonical URL parsing and normalization without network access."""

import ipaddress
import re
from dataclasses import dataclass
from urllib.parse import urlsplit, urlunsplit

import tldextract

# Disable live suffix list fetches so URL parsing is 100% offline and deterministic.
_EXTRACTOR = tldextract.TLDExtract(suffix_list_urls=(), cache_dir=None)

_ALLOWED_SCHEMES = frozenset({"http", "https"})
_SCHEME_PATTERN = re.compile(r"^([a-zA-Z][a-zA-Z0-9+.-]*):")


class InvalidURLError(ValueError):
    """Raised when a submitted string cannot be parsed as a valid HTTP(S) URL."""


@dataclass(frozen=True, slots=True)
class ParsedURL:
    """Normalized URL and extracted host/domain components."""

    original_url: str
    normalized_url: str
    scheme: str
    host: str
    port: int | None
    path: str
    query: str
    subdomain: str
    domain_label: str
    suffix: str
    registrable_domain: str
    is_ip: bool
    has_userinfo: bool


def _is_ip_literal(host: str) -> bool:
    """Return True if host is an IPv4 or IPv6 address literal."""
    cleaned = host.strip("[]")
    try:
        ipaddress.ip_address(cleaned)
        return True
    except ValueError:
        return False


def parse_and_normalize_url(raw_url: str) -> ParsedURL:
    """Validate, canonicalize, and decompose an HTTP/HTTPS URL.

    Raises:
        InvalidURLError: If the input is empty, uses a non-HTTP(S) scheme,
            contains whitespace/control characters, or lacks a valid host.
    """
    if not isinstance(raw_url, str):
        raise InvalidURLError("URL must be a string.")

    candidate = raw_url.strip()
    if not candidate or len(candidate) > 2048:
        raise InvalidURLError("URL must be between 1 and 2048 characters.")

    if any(ch.isspace() or ord(ch) < 32 for ch in candidate):
        raise InvalidURLError("URL contains invalid whitespace or control characters.")

    if "://" not in candidate:
        scheme_match = _SCHEME_PATTERN.match(candidate)
        if scheme_match and scheme_match.group(1).lower() not in _ALLOWED_SCHEMES:
            raise InvalidURLError(f"Unsupported URL scheme: {scheme_match.group(1)}")
        candidate = f"http://{candidate}"

    try:
        parts = urlsplit(candidate)
    except ValueError as exc:
        raise InvalidURLError(f"Malformed URL: {exc}") from exc

    scheme = parts.scheme.lower()
    if scheme not in _ALLOWED_SCHEMES:
        raise InvalidURLError(f"Unsupported URL scheme: {scheme or 'none'}")

    if not parts.netloc:
        raise InvalidURLError("URL is missing a host name.")

    has_userinfo = "@" in parts.netloc
    host = (parts.hostname or "").lower().rstrip(".")
    if not host:
        raise InvalidURLError("URL is missing a valid host name.")

    try:
        port = parts.port
    except ValueError as exc:
        raise InvalidURLError(f"Invalid port in URL: {exc}") from exc

    is_default_port = (scheme == "http" and port == 80) or (scheme == "https" and port == 443)
    effective_port = None if (port is None or is_default_port) else port

    path = parts.path or "/"
    query = parts.query

    is_ip = _is_ip_literal(host)
    if is_ip:
        subdomain = ""
        domain_label = host
        suffix = ""
        registrable_domain = host
    else:
        ext = _EXTRACTOR(host)
        subdomain = ext.subdomain.lower()
        domain_label = ext.domain.lower()
        suffix = ext.suffix.lower()
        if domain_label and suffix:
            registrable_domain = f"{domain_label}.{suffix}"
        else:
            registrable_domain = host

    formatted_host = f"[{host}]" if ":" in host else host
    netloc = f"{formatted_host}:{effective_port}" if effective_port is not None else formatted_host
    # Preserve userinfo flag in analysis while storing clean canonical URL without fragment.
    normalized_url = urlunsplit((scheme, netloc, path, query, ""))

    return ParsedURL(
        original_url=raw_url.strip(),
        normalized_url=normalized_url,
        scheme=scheme,
        host=host,
        port=effective_port,
        path=path,
        query=query,
        subdomain=subdomain,
        domain_label=domain_label,
        suffix=suffix,
        registrable_domain=registrable_domain,
        is_ip=is_ip,
        has_userinfo=has_userinfo,
    )
