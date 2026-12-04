"""Fetch live phishing (OpenPhish, PhishTank) and benign (Tranco) URL feeds into data/raw/."""

import argparse
import csv
import io
import logging
import os
import shutil
import tempfile
import urllib.error
import urllib.request
import zipfile
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from app.config import PROJECT_ROOT
from ml_pipeline.load_data import DEFAULT_RAW_DIR

logger = logging.getLogger(__name__)

OPENPHISH_FEED_URL = "https://openphish.com/feed.txt"
PHISHTANK_FEED_URL = "https://data.phishtank.com/data/online-valid.csv"
TRANCO_FEED_URL = "https://tranco-list.eu/top-1m.csv.zip"
DEFAULT_USER_AGENT = "Sentinel-FeedFetcher/1.0 (+self-hosted-security)"


@dataclass(frozen=True, slots=True)
class FeedSpec:
    """Configuration for a remote threat-intel or benign top-domains feed."""

    name: str
    url: str
    filename: str
    extract_csv_from_zip: bool = False


@dataclass(frozen=True, slots=True)
class FeedFetchResult:
    """Outcome of fetching a single feed."""

    name: str
    url: str
    target_path: Path
    success: bool
    bytes_written: int = 0
    record_count: int = 0
    error: str | None = None


def default_feed_specs() -> dict[str, FeedSpec]:
    """Return default feed specifications, honoring optional PHISHTANK_APP_KEY."""
    phishtank_key = os.environ.get("PHISHTANK_APP_KEY", "").strip()
    phishtank_url = (
        f"https://data.phishtank.com/data/{phishtank_key}/online-valid.csv"
        if phishtank_key
        else PHISHTANK_FEED_URL
    )
    return {
        "openphish": FeedSpec(
            name="openphish",
            url=os.environ.get("OPENPHISH_FEED_URL", OPENPHISH_FEED_URL),
            filename="feed.txt",
        ),
        "phishtank": FeedSpec(
            name="phishtank",
            url=os.environ.get("PHISHTANK_FEED_URL", phishtank_url),
            filename="verified_online.csv",
        ),
        "tranco": FeedSpec(
            name="tranco",
            url=os.environ.get("TRANCO_FEED_URL", TRANCO_FEED_URL),
            filename="top-1m.csv.zip",
            extract_csv_from_zip=True,
        ),
    }


def _default_download(url: str, timeout: int) -> bytes:
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": DEFAULT_USER_AGENT,
            "Accept": "text/csv,text/plain,application/zip,*/*",
        },
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310
        return response.read()


def _validate_and_count(spec: FeedSpec, raw_bytes: bytes) -> int:
    """Verify downloaded payload matches expected format before replacing local files."""
    if not raw_bytes:
        raise ValueError(f"Empty response received from {spec.url}")

    if spec.name == "openphish":
        text = raw_bytes.decode("utf-8", errors="ignore")
        lines = [line.strip() for line in text.splitlines() if line.strip() and not line.startswith("#")]
        if not lines or not any(line.startswith(("http://", "https://")) for line in lines[:20]):
            raise ValueError("OpenPhish payload did not contain valid HTTP/HTTPS URL lines.")
        return len(lines)

    if spec.name == "phishtank":
        text = raw_bytes.decode("utf-8", errors="ignore")
        first_chunk = text[:512].lstrip().lower()
        if first_chunk.startswith("<!doctype") or first_chunk.startswith("<html"):
            raise ValueError("PhishTank returned an HTML page instead of CSV (possible rate limit).")
        reader = csv.reader(io.StringIO(text))
        header = next(reader, None)
        if not header or "url" not in [col.strip().lower() for col in header]:
            raise ValueError("PhishTank CSV payload is missing expected 'url' header column.")
        return sum(1 for row in reader if row)

    if spec.name == "tranco":
        with zipfile.ZipFile(io.BytesIO(raw_bytes), "r") as zf:
            csv_names = [name for name in zf.namelist() if name.lower().endswith(".csv")]
            if not csv_names:
                raise ValueError("Tranco ZIP archive does not contain a .csv file.")
            with zf.open(csv_names[0], "r") as handle:
                row_count = sum(1 for _ in io.TextIOWrapper(handle, encoding="utf-8", errors="ignore"))
        if row_count == 0:
            raise ValueError("Tranco CSV inside ZIP archive is empty.")
        return row_count

    return len(raw_bytes)


def _atomic_write_bytes(target_path: Path, data: bytes) -> None:
    target_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        dir=target_path.parent,
        prefix=f".{target_path.name}.",
        suffix=".tmp",
        delete=False,
    ) as tmp:
        tmp.write(data)
        tmp_path = Path(tmp.name)
    tmp_path.replace(target_path)


def _extract_tranco_csv(zip_bytes: bytes, csv_path: Path) -> None:
    """Extract top-1m.csv atomically so load_data.py always sees fresh Tranco data."""
    with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
        csv_names = [name for name in zf.namelist() if name.lower().endswith(".csv")]
        if not csv_names:
            raise ValueError("Tranco archive contains no CSV member.")
        with zf.open(csv_names[0], "r") as member:
            with tempfile.NamedTemporaryFile(
                dir=csv_path.parent,
                prefix=".top-1m.",
                suffix=".tmp",
                delete=False,
            ) as tmp:
                shutil.copyfileobj(member, tmp)
                tmp_path = Path(tmp.name)
    tmp_path.replace(csv_path)


def fetch_feed(
    spec: FeedSpec,
    *,
    raw_dir: Path = DEFAULT_RAW_DIR,
    timeout: int = 45,
    downloader: Callable[[str, int], bytes] = _default_download,
) -> FeedFetchResult:
    """Download, validate, and atomically store a single feed in raw_dir."""
    target_path = raw_dir / spec.filename
    try:
        payload = downloader(spec.url, timeout)
        record_count = _validate_and_count(spec, payload)
        _atomic_write_bytes(target_path, payload)
        if spec.extract_csv_from_zip:
            _extract_tranco_csv(payload, raw_dir / "top-1m.csv")
        logger.info(
            "Fetched %s (%d records, %d bytes) -> %s",
            spec.name,
            record_count,
            len(payload),
            target_path,
        )
        return FeedFetchResult(
            name=spec.name,
            url=spec.url,
            target_path=target_path,
            success=True,
            bytes_written=len(payload),
            record_count=record_count,
        )
    except (urllib.error.URLError, TimeoutError, zipfile.BadZipFile, OSError, ValueError) as exc:
        logger.warning("Failed to fetch %s from %s: %s", spec.name, spec.url, exc)
        return FeedFetchResult(
            name=spec.name,
            url=spec.url,
            target_path=target_path,
            success=False,
            error=str(exc),
        )


def fetch_all_feeds(
    *,
    raw_dir: Path = DEFAULT_RAW_DIR,
    feeds: list[str] | None = None,
    timeout: int = 45,
    downloader: Callable[[str, int], bytes] = _default_download,
) -> list[FeedFetchResult]:
    """Fetch requested feeds (default: all) into raw_dir."""
    specs = default_feed_specs()
    selected = feeds or list(specs.keys())

    results: list[FeedFetchResult] = []
    for name in selected:
        spec = specs.get(name)
        if spec is None:
            raise ValueError(f"Unknown feed '{name}'. Expected one of: {', '.join(specs)}")
        results.append(fetch_feed(spec, raw_dir=raw_dir, timeout=timeout, downloader=downloader))
    return results


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    parser = argparse.ArgumentParser(
        description="Fetch live phishing and benign URL feeds into data/raw/."
    )
    parser.add_argument(
        "--raw-dir",
        type=Path,
        default=DEFAULT_RAW_DIR,
        help=f"Destination directory for raw feeds (default: {PROJECT_ROOT / 'data' / 'raw'}).",
    )
    parser.add_argument(
        "--feeds",
        nargs="+",
        choices=("openphish", "phishtank", "tranco"),
        default=["openphish", "phishtank", "tranco"],
        help="Subset of feeds to fetch (default: all).",
    )
    parser.add_argument(
        "--timeout",
        type=int,
        default=45,
        help="HTTP request timeout in seconds per feed (default: 45).",
    )
    parser.add_argument(
        "--strict",
        action="store_true",
        help="Exit with non-zero status if any selected feed fails to download.",
    )
    args = parser.parse_args()

    results = fetch_all_feeds(raw_dir=args.raw_dir, feeds=args.feeds, timeout=args.timeout)
    succeeded = sum(1 for item in results if item.success)
    for item in results:
        if item.success:
            print(
                f"[OK]   {item.name:<10} {item.record_count:>7} records  "
                f"({item.bytes_written:,} bytes) -> {item.target_path}"
            )
        else:
            print(f"[FAIL] {item.name:<10} {item.error}")

    if args.strict and succeeded < len(results):
        return 1
    if succeeded == 0:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
