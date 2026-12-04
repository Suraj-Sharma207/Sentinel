# Changelog

All notable changes to Sentinel are documented in this file.

## [1.0.2] - 2026-12-04 — Hardening, Caching, LAN-Safe Rate Limiting & UI Polish

### Added
- **Extension Zero-Flash Blocking & Session Caching (`extension/`):**
  - Added `GET /api/check/policy` (`server/app/api/check.py`) and Chrome `declarativeNetRequest` policy sync (`extension/background.js`, `chrome.alarms` every 2 minutes) to block Allow/Block-listed URLs prior to page load (including clicks inside PDFs) while preserving Verdict History logging via `LOG_POLICY_BLOCK`.
  - Added 5-minute `chrome.storage.session` verdict cache, model-version cache invalidation, and `CLEAR_CACHES` / `SYNC_POLICY` lifecycle handlers (`extension/options.js`).
  - Added persistent per-browser `extensionClientId` (`X-Client-ID` header) paired with trusted proxy IP resolution and `RATE_LIMIT_LAN_MULTIPLIER` (`server/app/api/deps.py`, `server/app/config.py`) so staff behind a shared office LAN/NAT and WFH staff both operate reliably without false `429` errors.
- **Admin Console Stale-While-Revalidate Cache & DB Performance (`client/`, `server/`):**
  - Added `client/src/utils/queryCache.js` (SWR retention + in-flight `GET` deduplication in `client/src/api/http.js` + mutation invalidation across all 5 views).
  - Configured persistent SQLAlchemy `QueuePool` (`pool_size=5`, `max_overflow=10`, `pool_pre_ping=True`, `pool_recycle=240`), composite DB indexes (`verdicts(checked_at)`, `verdicts(verdict, source)`, `reports(status, created_at)`), single-query window-function pagination (`func.count().over()`) in `verdicts.py` and `reports.py`, SQL `COUNT(*)` feedback readiness in `models.py`, and a 20s in-memory `ListEntryRecord` cache (`verdict_service.py`).
- **Release & Evaluation Documentation:** Updated `README.md` (5-stage lifecycle guide), `MODEL_CARD.md` (held-out threshold & false-positive analysis), and security audit tests (`tests/test_api_check.py`).

### Changed
- **Security & Auth Hardening:** Rejected blank/whitespace API keys in `Settings` and `deps.py`, filtered wildcard `*` CORS origins when credentials are enabled, restricted CORS methods/headers, added a sanitized global 500 JSON exception handler (`server/app/main.py`), and narrowed broad exception catches.
- **Plain-English Explanations & Copy:** Restricted `"extra prefixes"` warnings to `effective_subdomain_count > 1` excluding standard `www.`, mapped high-entropy/mixed-alphanumeric paths to clear link-path explanations (`server/app/ml/features.py`, `explainer.py`), verified live credentials read-only in `extension/options.js` via `GET /api/check/policy`, and unified branding to **Sentinel**.
- **Color System Refactor (`client/src/`, `extension/styles.css`):** Upgraded dark surfaces to neutral charcoal (`#0A0A0C` / `#121215` / `#222226`), light neutrals to crisp zinc (`#FAFAFA` / `#FFFFFF` / `#E4E4E7`), unified cobalt blue brand accents (`#2563EB` / `#3B82F6`), and de-noised non-threat table metadata pills.

## [1.0.1] - 2026-12-02 — Production Model (`v1.0.1`), Active-Learning Retraining & Packaging

### Added
- Trained production `RandomForestClassifier` bundle (`v1.0.1` in `models/phishing_model.joblib`, `0.9310` F1, `0.9633` Precision, `0.9818` ROC-AUC across `84,995` unified URLs).
- `server/ml_pipeline/retrain.py` & `/api/models/retrain`: Gated active-learning retraining pipeline with side-by-side metric comparison, `--min-f1` enforcement, resolved false-positive merging (`--include-resolved-reports`), and in-console model activation (`POST /api/models/{id}/activate`).
- `docker-compose.yml`, `.dockerignore`, `server/Dockerfile`, `client/Dockerfile`, `client/nginx.conf`, and `MODEL_CARD.md`.

## [1.0.0] - 2026-11-30 — Initial Core Platform (Data, ML, Backend, Extension & Admin Console)

### Added
- **Data & Baseline Classifier (`server/ml_pipeline/`, `data/sample/`):** Initial phishing/benign dataset pipeline (`server/ml_pipeline/fetch_feeds.py` for OpenPhish, PhishTank, and Tranco benign top-sites; `load_data.py` unification), offline evaluation fixtures in `data/sample/`, and baseline `RandomForestClassifier` training (`train.py`).
- **ML & SHAP Explainability (`server/app/ml/`):** 24 deterministic URL-only features (`features.py`), offline URL canonicalization (`url_normalizer.py`), and `ShapUrlExplainer` (`explainer.py`) generating >=2 plain-English sentences per verdict.
- **FastAPI + SQLAlchemy Backend (`server/app/`):** Strict verdict evaluation pipeline (`Allow List -> Block List -> 24h DB Cache -> ML + SHAP`), `X-API-Key` role separation (`EXTENSION_API_KEY` vs. `ADMIN_API_KEY`), sliding-window rate limiting, and startup table creation/seeding (`seed.py`).
- **Chromium Manifest V3 Extension (`extension/`):** Link interception (`content.js`), plain-English warning screen (`warning.html`, `warning.js`) enforcing IT policy blocks vs. ML warnings with 15s `ALLOW_ONCE` bypass, and false-positive reporting (`POST /api/reports`).
- **React 19 Admin Console (`client/`):** Memory-only `ADMIN_API_KEY` auth, Light/Dark/Device themes, Overview KPIs, Verdict History, Allow & Block Lists, Staff Reports triage, and Models & Metrics viewer.
