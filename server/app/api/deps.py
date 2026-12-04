"""Authentication, rate limiting, and shared FastAPI dependencies."""

import hmac
import ipaddress
import math
import re
import time
from collections import defaultdict, deque
from threading import Lock

from fastapi import Depends, HTTPException, Request, Security, status
from fastapi.security import APIKeyHeader

from app.config import Settings, get_settings
from app.ml.predictor import PhishingPredictor

_API_KEY_HEADER = APIKeyHeader(name="X-API-Key", auto_error=False)
_CLIENT_ID_PATTERN = re.compile(r"^[a-zA-Z0-9._:@-]{1,128}$")


def _is_trusted_proxy_hop(host: str) -> bool:
    """Return True if the direct peer IP is loopback/private (or Starlette's testclient)."""
    if not host or host == "testclient":
        return True
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        return False
    return addr.is_loopback or addr.is_private or addr.is_link_local


def _resolve_client_ip(request: Request) -> str:
    """Resolve client IP, honoring forwarded headers only from trusted proxy/loopback hops."""
    direct_host = request.client.host if request.client else "unknown"
    if _is_trusted_proxy_hop(direct_host):
        forwarded_for = request.headers.get("X-Forwarded-For", "").strip()
        if forwarded_for:
            first_hop = forwarded_for.split(",")[0].strip()
            if first_hop:
                return first_hop
        real_ip = request.headers.get("X-Real-IP", "").strip()
        if real_ip:
            return real_ip
    return direct_host


def _extract_client_id(request: Request) -> str | None:
    """Extract sanitized per-browser extension ID from X-Client-ID if present."""
    raw = request.headers.get("X-Client-ID", "").strip()
    if raw and _CLIENT_ID_PATTERN.match(raw):
        return raw
    return None


class SlidingWindowRateLimiter:
    """Thread-safe in-memory sliding-window rate limiter keyed by client + API key."""

    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = Lock()

    def check(self, key: str, *, max_requests: int, window_seconds: int) -> None:
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            bucket = self._hits[key]
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if len(bucket) >= max_requests:
                retry_after = max(1, math.ceil(bucket[0] + window_seconds - now))
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Rate limit exceeded. Please retry shortly.",
                    headers={"Retry-After": str(retry_after)},
                )
            bucket.append(now)

            if len(self._hits) > 2000:
                stale_keys = [
                    k for k, q in self._hits.items() if not q or q[-1] <= cutoff
                ]
                for stale_key in stale_keys:
                    del self._hits[stale_key]

    def reset(self) -> None:
        """Clear tracked hits (useful in unit tests)."""
        with self._lock:
            self._hits.clear()


rate_limiter = SlidingWindowRateLimiter()


def get_app_settings(request: Request) -> Settings:
    """Resolve settings from app.state if configured, else cached global settings."""
    return getattr(request.app.state, "settings", None) or get_settings()


def _authenticate_and_rate_limit(
    request: Request,
    api_key: str | None,
    settings: Settings,
) -> str:
    """Validate X-API-Key in constant time, enforce rate limiting, and return role."""
    supplied_key = (api_key or "").strip()
    if not supplied_key:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing X-API-Key header.",
        )

    ext_key = settings.extension_api_key.strip()
    admin_key = settings.admin_api_key.strip()
    is_extension = bool(ext_key) and hmac.compare_digest(supplied_key, ext_key)
    is_admin = bool(admin_key) and hmac.compare_digest(supplied_key, admin_key)
    if not (is_extension or is_admin):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid API key.",
        )

    client_ip = _resolve_client_ip(request)
    role = "admin" if is_admin else "staff"
    client_id = _extract_client_id(request) if role == "staff" else None

    if client_id is not None:
        # Per-browser quota lets many employees on the same office LAN/NAT coexist cleanly,
        # while the shared-IP ceiling protects against distributed flood abuse.
        rate_limiter.check(
            f"{role}:{client_ip}:{client_id}",
            max_requests=settings.rate_limit_requests,
            window_seconds=settings.rate_limit_window_seconds,
        )
        rate_limiter.check(
            f"{role}-ip:{client_ip}",
            max_requests=settings.rate_limit_requests * settings.rate_limit_lan_multiplier,
            window_seconds=settings.rate_limit_window_seconds,
        )
    else:
        rate_limiter.check(
            f"{role}:{client_ip}",
            max_requests=settings.rate_limit_requests,
            window_seconds=settings.rate_limit_window_seconds,
        )
    return role


def require_staff_or_admin_key(
    request: Request,
    api_key: str | None = Security(_API_KEY_HEADER),
    settings: Settings = Depends(get_app_settings),
) -> str:
    """Allow either extension staff key or admin key."""
    return _authenticate_and_rate_limit(request, api_key, settings)


def require_admin_key(
    request: Request,
    api_key: str | None = Security(_API_KEY_HEADER),
    settings: Settings = Depends(get_app_settings),
) -> str:
    """Allow only the admin API key; return 403 if an extension key is used."""
    role = _authenticate_and_rate_limit(request, api_key, settings)
    if role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin API key required.",
        )
    return role


def get_optional_predictor(request: Request) -> PhishingPredictor | None:
    """Return the loaded ML predictor if available, else None."""
    return getattr(request.app.state, "predictor", None)
