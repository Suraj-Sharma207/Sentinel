"""Load and unify phishing and benign URL datasets from data/raw/ or data/sample/."""

import argparse
import csv
import io
import logging
import random
import zipfile
from pathlib import Path

import pandas as pd

from app.config import PROJECT_ROOT
from app.services.url_normalizer import InvalidURLError, parse_and_normalize_url

logger = logging.getLogger(__name__)

DEFAULT_RAW_DIR = PROJECT_ROOT / "data" / "raw"
DEFAULT_SAMPLE_DIR = PROJECT_ROOT / "data" / "sample"
DEFAULT_OUTPUT_PATH = PROJECT_ROOT / "data" / "processed" / "dataset.csv"

# Diverse benign path/subdomain/query building blocks so benign URLs span natural lengths and depths.
_BENIGN_SUBDOMAINS: tuple[str, ...] = (
    "",
    "",
    "",
    "www.",
    "www.",
    "docs.",
    "support.",
    "blog.",
    "developer.",
    "app.",
    "status.",
)
_BENIGN_PATH_WORDS: tuple[str, ...] = (
    "about",
    "docs",
    "api",
    "blog",
    "news",
    "pricing",
    "features",
    "support",
    "help",
    "guides",
    "tutorial",
    "products",
    "catalog",
    "company",
    "team",
    "careers",
    "privacy",
    "terms",
    "search",
    "releases",
    "overview",
    "getting-started",
    "reference",
    "issues",
    "projects",
    "articles",
    "library",
    "en",
    "v2",
    "2026",
    "fastapi",
    "python",
    "community",
    "changelog",
    "download",
    "index.html",
)
_BENIGN_QUERIES: tuple[str, ...] = (
    "",
    "",
    "",
    "",
    "ref=nav",
    "page=2",
    "lang=en",
    "tab=overview",
    "q=getting+started",
    "sort=recent",
)


def _generate_benign_url(domain: str, rng: random.Random) -> str:
    """Create a realistic benign URL from a top-1m domain with varied depth and length."""
    clean_domain = domain.removeprefix("www.")
    if domain.startswith("www.") and rng.random() < 0.5:
        subdomain = "www."
    else:
        subdomain = rng.choice(_BENIGN_SUBDOMAINS)

    depth = rng.choices((0, 1, 2, 3), weights=(0.30, 0.30, 0.25, 0.15), k=1)[0]
    if depth == 0:
        path = "/"
    else:
        segments = rng.sample(_BENIGN_PATH_WORDS, k=depth)
        path = "/" + "/".join(segments)

    query = rng.choice(_BENIGN_QUERIES)
    suffix = f"?{query}" if query and depth > 0 else ""
    return f"https://{subdomain}{clean_domain}{path}{suffix}"


def _load_phishtank(path: Path) -> list[dict[str, str | int]]:
    rows: list[dict[str, str | int]] = []
    if not path.exists():
        logger.warning("PhishTank file not found: %s", path)
        return rows

    with path.open("r", encoding="utf-8", errors="ignore", newline="") as handle:
        reader = csv.DictReader(handle)
        for record in reader:
            raw_url = (record.get("url") or "").strip()
            if not raw_url:
                continue
            verified = (record.get("verified") or "yes").strip().lower()
            online = (record.get("online") or "yes").strip().lower()
            if verified not in {"yes", "true", "1", ""}:
                continue
            if online not in {"yes", "true", "1", ""}:
                continue
            rows.append({"url": raw_url, "label": 1, "source": "phishtank"})
    return rows


def _load_openphish(path: Path) -> list[dict[str, str | int]]:
    rows: list[dict[str, str | int]] = []
    if not path.exists():
        logger.warning("OpenPhish file not found: %s", path)
        return rows

    with path.open("r", encoding="utf-8", errors="ignore") as handle:
        for line in handle:
            raw_url = line.strip()
            if not raw_url or raw_url.startswith("#"):
                continue
            rows.append({"url": raw_url, "label": 1, "source": "openphish"})
    return rows


def _iter_top_domain_rows(path: Path) -> list[list[str]]:
    """Read CSV rows from either a plain .csv file or a .csv.zip archive."""
    if path.suffix.lower() == ".zip":
        with zipfile.ZipFile(path, "r") as zf:
            csv_members = [name for name in zf.namelist() if name.lower().endswith(".csv")]
            if not csv_members:
                raise FileNotFoundError(f"No .csv file found inside archive: {path}")
            with zf.open(csv_members[0], "r") as raw_member:
                text_stream = io.TextIOWrapper(raw_member, encoding="utf-8", errors="ignore", newline="")
                return list(csv.reader(text_stream))

    with path.open("r", encoding="utf-8", errors="ignore", newline="") as handle:
        return list(csv.reader(handle))


def _load_top_domains(
    path: Path,
    *,
    max_benign: int,
    seed: int = 42,
) -> list[dict[str, str | int]]:
    rows: list[dict[str, str | int]] = []
    if not path.exists():
        logger.warning("Top-sites file not found: %s", path)
        return rows

    rng = random.Random(seed)
    for idx, parts in enumerate(_iter_top_domain_rows(path)):
        if not parts:
            continue
        # Support both headerless "rank,domain" (Tranco) and headered CSVs.
        candidate = parts[1].strip() if len(parts) >= 2 else parts[0].strip()
        if idx == 0 and candidate.lower() in {"domain", "url", "host", "site"}:
            continue
        if not candidate or "." not in candidate:
            continue

        if "://" in candidate:
            raw_url = candidate
        else:
            raw_url = _generate_benign_url(candidate, rng)

        rows.append({"url": raw_url, "label": 0, "source": "tranco"})
        if len(rows) >= max_benign:
            break
    return rows


def _resolve_existing(directory: Path, candidates: tuple[str, ...]) -> Path:
    """Return the first existing file from candidate filenames, or the primary path."""
    for name in candidates:
        candidate = directory / name
        if candidate.exists():
            return candidate
    return directory / candidates[0]


def build_dataset(
    *,
    use_sample: bool = False,
    raw_dir: Path = DEFAULT_RAW_DIR,
    sample_dir: Path = DEFAULT_SAMPLE_DIR,
    max_benign: int | None = None,
    seed: int = 42,
) -> pd.DataFrame:
    """Load phishing + benign feeds, normalize URLs, deduplicate, and return a DataFrame."""
    if use_sample:
        phishtank_path = sample_dir / "phishtank_sample.csv"
        openphish_path = sample_dir / "openphish_sample.txt"
        top1m_path = sample_dir / "top1m_sample.csv"
    else:
        phishtank_path = _resolve_existing(raw_dir, ("phishtank.csv", "verified_online.csv"))
        openphish_path = _resolve_existing(raw_dir, ("openphish.txt", "feed.txt"))
        top1m_path = _resolve_existing(raw_dir, ("top-1m.csv", "top-1m.csv.zip"))

    phishing_rows = _load_phishtank(phishtank_path) + _load_openphish(openphish_path)
    # Default to a balanced 1:1 benign count matching phishing rows (minimum 1000 for raw feeds).
    benign_limit = (
        max_benign
        if max_benign is not None
        else max(len(phishing_rows), 100 if use_sample else 1000)
    )
    benign_rows = _load_top_domains(top1m_path, max_benign=benign_limit, seed=seed)

    raw_rows = phishing_rows + benign_rows
    if not raw_rows:
        raise FileNotFoundError(
            "No input URLs could be loaded. Place phishtank.csv/verified_online.csv, "
            f"openphish.txt/feed.txt, and top-1m.csv(.zip) in {raw_dir} or run with --sample."
        )

    cleaned: dict[str, dict[str, str | int]] = {}
    skipped = 0
    for item in raw_rows:
        try:
            parsed = parse_and_normalize_url(str(item["url"]))
        except InvalidURLError:
            skipped += 1
            continue

        norm = parsed.normalized_url
        # Keep phishing label if a URL somehow appears in both phishing and benign feeds.
        existing = cleaned.get(norm)
        if existing is None or (int(item["label"]) == 1 and int(existing["label"]) == 0):
            cleaned[norm] = {
                "url": parsed.original_url,
                "normalized_url": norm,
                "registrable_domain": parsed.registrable_domain,
                "label": int(item["label"]),
                "source": str(item["source"]),
            }

    df = pd.DataFrame(cleaned.values())
    logger.info(
        "Built dataset: %d total rows (%d phishing, %d benign, %d skipped)",
        len(df),
        int((df["label"] == 1).sum()),
        int((df["label"] == 0).sum()),
        skipped,
    )
    return df


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    parser = argparse.ArgumentParser(description="Build unified phishing/benign URL dataset.")
    parser.add_argument(
        "--sample",
        action="store_true",
        help="Use offline sample files from data/sample/ instead of data/raw/.",
    )
    parser.add_argument(
        "--max-benign",
        type=int,
        default=None,
        help="Maximum benign URLs to load from top-1m (default: balanced 1:1 with phishing).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT_PATH,
        help="Output CSV path.",
    )
    args = parser.parse_args()

    df = build_dataset(use_sample=args.sample, max_benign=args.max_benign)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(args.output, index=False)
    print(f"Saved {len(df)} rows to {args.output}")
    print(df["source"].value_counts().to_string())


if __name__ == "__main__":
    main()
