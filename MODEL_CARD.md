# Model Card — Sentinel URL Classifier (`v1.0.1`)

## Model Overview

- **Model Name**: Sentinel URL Classifier
- **Active Version**: `v1.0.1` (trained `2026-11-30T09:43:57Z`)
- **Algorithm**: `RandomForestClassifier` (`scikit-learn`)
- **Hyperparameters**: `n_estimators=200`, `max_depth=16`, `min_samples_leaf=2`, `class_weight="balanced"`, `random_state=42`
- **Decision Threshold**: `0.50` default (configurable at runtime via `PHISHING_THRESHOLD` in `.env`, bounded `[0.05, 0.95]`)
- **Explainability**: `shap.TreeExplainer` (`server/app/ml/explainer.py`) generating at least two plain-English sentences per verdict
- **Artifacts**: `models/phishing_model.joblib` and `models/phishing_model_metrics.json`

## Intended Use

Sentinel classifies clicked HTTP/HTTPS URLs as `safe` or `phishing` in real time for organization staff via a browser extension (`extension/`) and self-hosted FastAPI backend (`server/`).

It is designed as a **layered URL-only lexical defense** behind explicit IT Allow/Block overrides (`Allow List -> Block List -> 24h Cache -> ML + SHAP`) and paired with a false-positive reporting workflow.

## Training & Evaluation Dataset (`v1.0.1`)

The `v1.0.1` dataset was assembled via `server/ml_pipeline/load_data.py` after URL normalization and deduplication (retaining `label=1` if a normalized URL appeared in both phishing and benign sources):

| Source | Label | Samples | Notes |
| :--- | :--- | ---: | :--- |
| PhishTank (`verified_online.csv`) | `1` (phishing) | 42,117 | Verified online phishing URLs |
| OpenPhish (`feed.txt`) | `1` (phishing) | 300 | Active community phishing feed URLs |
| Tranco (`top-1m.csv`) | `0` (benign) | 42,578 | Top domains expanded with varied synthetic benign paths/subdomains/queries |
| **Total** | — | **84,995** | **42,417 phishing / 42,578 benign** |

- **Split Strategy**: 80/20 `StratifiedShuffleSplit` (`random_state=42`)
  - **Train set**: 67,996 URLs
  - **Held-out test set**: 16,999 URLs

## Held-Out Test Performance (`v1.0.1`)

| Metric | Score |
| :--- | ---: |
| **F1 Score** | **0.9310** |
| **Precision** | **0.9633** |
| **Recall** | **0.9007** |
| **Accuracy** | **0.9333** |
| **ROC-AUC** | **0.9818** |

**Confusion Matrix (Test Set, `n = 16,999` at threshold `0.50`):**

| | Predicted Safe (`0`) | Predicted Phishing (`1`) |
| :--- | ---: | ---: |
| **Actual Safe (`0`)** | 8,225 (TN) | 291 (FP) |
| **Actual Phishing (`1`)** | 842 (FN) | 7,641 (TP) |

## Decision Threshold & False-Positive Review

`v1.0.1` uses a default decision threshold of **`0.50`** (`PHISHING_THRESHOLD=0.50` in `server/app/config.py`). Threshold sweeps on the 16,999-URL held-out test split confirmed that `0.50` achieves the best F1/Precision balance:

| Threshold | Precision | Recall | F1 Score | False Positives | False Negatives |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **`0.50` (Active)** | **0.9633** | **0.9007** | **0.9310** | **291** | **842** |
| `0.55` | 0.9724 | 0.8887 | 0.9287 | 214 | 944 |
| `0.60` | 0.9787 | 0.8701 | 0.9212 | 161 | 1,102 |
| `0.65` | 0.9844 | 0.8491 | 0.9118 | 114 | 1,280 |

- **Why `0.50` is retained:** Raising the threshold to `0.55` reduces test FPs by `77` URLs but drops F1 (`0.9310` -> `0.9287`) and misses `102` additional phishing links (`Recall` drops from `90.07%` to `88.87%`). On the `data/sample/` benchmark (`n = 200`), `0.50` also achieves the highest F1 (`0.9754`, `96.12%` Precision, `99.00%` Recall).
- **Observed False-Positive Patterns:** Reviewing the `291` held-out FPs at `0.50` showed they primarily occur on synthetic Tranco subdomains using prefixes like `app.`, `support.`, or `developer.` combined with numeric/hyphenated domains or uncommon TLDs (for example, `.click`), or legitimate URLs with long high-entropy path tokens.
- **Admin False-Positive Override & Learning Loop:**
  1. Staff can click **Report a False Positive** on the extension warning screen (`POST /api/reports`).
  2. Admins can immediately whitelist affected domains or exact URLs in **Allow & Block Lists** (`POST /api/lists`) or approve the report in **Staff Reports** (`PATCH /api/reports/{id}` with `add_to_allow_list=true`), which takes strict precedence over ML predictions and flushes cached verdicts.
  3. Approved false-positive reports and URL-scoped rules feed directly into candidate retraining (`--include-resolved-reports`), permanently teaching future model versions to classify those patterns as safe.

## Feature Set (`FEATURE_NAMES` — 24 Features)

All 24 features in `server/app/ml/features.py` are deterministic and computed purely from the normalized URL string without external network calls:

1. **Length & Path Structure**: `url_length`, `host_length`, `path_length`, `query_length`, `path_depth`, `subdomain_depth`, `dot_count_host`
2. **Character Composition & Entropy**: `url_entropy`, `host_entropy`, `hyphen_count_host`, `digit_count_host`, `digit_ratio_host`, `special_char_count`
3. **Protocol & Host Indicators**: `has_ip_host`, `has_punycode`, `has_at_symbol`, `has_non_standard_port`, `is_https`
4. **Domain Risk & Spoofing Signals**: `is_high_risk_tld`, `is_tunnel_or_shortener`, `suspicious_token_count`, `suspicious_token_in_host`, `brand_lookalike_match`, `brand_in_non_official_host`

Official brand domains (`BRAND_OFFICIAL_DOMAINS` in `server/app/ml/features.py`) are excluded from `brand_lookalike_match` and `brand_in_non_official_host` so legitimate brand portals are not penalized.

## Limitations & Failure Modes

- **URL-only inspection**: The model does not fetch page HTML, inspect TLS certificates, query WHOIS/domain age, or perform DNS resolution. Compromise of a legitimate domain (e.g., an arbitrary clean path on an established SaaS host) may be scored `safe` unless added to the Block List.
- **Synthetic benign paths**: Benign training URLs are generated from Tranco top domains with representative path/query templates (`_generate_benign_url`). Legitimate internal portals with unusual URL patterns, link shorteners, or tunnel domains (`TUNNEL_AND_SHORTENER_DOMAINS`) may trigger false positives; admins can resolve these in one click via the Allow List or False-Positive Reports workflow.
- **Adversarial & concept drift**: Phishing infrastructure evolves quickly. Regular feed refreshes (`ml_pipeline.fetch_feeds`) and gated retraining (`ml_pipeline.retrain`) are recommended.

## Retraining & Activation Governance

Retraining is performed via `server/ml_pipeline/retrain.py`, which:
1. Optionally refreshes OpenPhish, PhishTank, and Tranco feeds and merges `resolved` false-positive reports from the database as benign (`0`) examples.
2. Trains a candidate model in `models/candidates/<version>/` without touching the live artifact.
3. Prints a side-by-side metric comparison (`f1`, `precision`, `recall`, `accuracy`, `roc_auc`, and confusion matrix) against the active model.
4. Enforces `--min-f1` (default `0.90`) and requires explicit operator confirmation before promoting the model to `models/phishing_model.joblib` and marking it `is_active=True` in `model_versions`.
