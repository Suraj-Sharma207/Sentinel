# Sentinel

Self-hosted phishing link protection service featuring a FastAPI + SQLAlchemy backend, a RandomForest ML classifier with plain-English SHAP explanations, a Chromium Manifest V3 browser extension, and a React Admin Console.

## Architecture

```text
+--------------------------+        POST /api/check        +-----------------------------------+
| Chromium MV3 Extension   | ----------------------------> | FastAPI Backend (server/)         |
| (extension/)             |   X-API-Key: EXTENSION_API_KEY|                                   |
| - declarativeNetRequest  |   X-Client-ID: <browser-uuid> | Precedence Pipeline:              |
| - 5m session verdict cache <---------------------------- | 1. Allow List  -> safe            |
| - warning.html + report  |   verdict + >=2 SHAP reasons  | 2. Block List  -> phishing        |
+--------------------------+                               | 3. 24h Cache   -> cached verdict    |
                                                           | 4. ML + SHAP   -> RandomForest      |
+--------------------------+   /api/verdicts, /api/lists,  +-----------------+-----------------+
| React Admin Console      |   /api/reports, /api/models                     |
| (client/)                | ------------------------------------------------v
| - ADMIN_API_KEY in memory|                               +-----------------------------------+
+--------------------------+                               | PostgreSQL / SQLite               |
                                                           | urls, model_versions, verdicts,   |
                                                           | lists, reports                    |
                                                           +-----------------------------------+
```

## Key Features

- **Strict Verdict Precedence (`server/app/services/verdict_service.py`)**:
  1. **Allow List** (`lists` table, exact URL or domain suffix) — always returns `safe`.
  2. **Block List** (`lists` table, exact URL or domain suffix) — always returns `phishing`.
  3. **24-Hour Verdict Cache** (`urls` table, version-scoped to the active ML model and auto-invalidated on list changes).
  4. **ML Classifier + SHAP (`RandomForestClassifier` + `shap.TreeExplainer`)** — extracts 24 deterministic URL-only lexical/structural features (`server/app/ml/features.py`) with zero outbound network requests to target URLs, returning at least two plain-English reasons (`server/app/ml/explainer.py`).
- **Chromium MV3 Extension (`extension/`)**:
  - Syncs Allow/Block rules into Chrome `declarativeNetRequest` (`GET /api/check/policy`) for zero-flash policy enforcement even from PDF links.
  - Caches checked verdicts for 5 minutes in `chrome.storage.session`, verifies credentials cleanly before locking Options, and attaches a per-browser `X-Client-ID` for LAN-safe rate limiting.
  - Strict Manifest V3 CSP compliance (`textContent`-only rendering, local `Inter` fonts, zero inline scripts).
- **Admin Console (`client/`)**:
  - React 19 + Vite + Tailwind CSS v4 console (`ADMIN_API_KEY` held in memory only) with Overview KPIs, Verdict History inspection, Allow/Block Lists management, Staff Reports triage, and Model Version governance.
  - Stale-while-revalidate query cache (`client/src/utils/queryCache.js`) with in-flight GET deduplication.

## Repository Layout

```text
Sentinel/
├── .env.example                 # Environment configuration template
├── docker-compose.yml           # Local Postgres 16 + FastAPI API + Nginx Admin Console
├── pyproject.toml               # Python dependencies, pytest, and ruff config
├── MODEL_CARD.md                # Model metrics, threshold review, features, limitations
├── CHANGELOG.md                 # Release history (v1.0.0 - v1.0.2)
├── models/
│   ├── phishing_model.joblib    # Active trained RandomForest artifact (v1.0.1)
│   └── phishing_model_metrics.json
├── data/
│   ├── sample/                  # Offline sample datasets for quick evaluation
│   └── raw/                     # Downloaded live feeds (gitignored)
├── server/                      # FastAPI backend, ORM models, ML inference & retraining CLI
├── client/                      # React 19 + Vite + Tailwind v4 Admin Console
├── extension/                   # Chromium Manifest V3 extension
└── tests/                       # Pytest unit & integration test suite
```

---

## Install

**Prerequisites:** Ensure **Docker Desktop** is installed and running (for Option A), along with **Google Chrome** or **Microsoft Edge** for the browser extension. *(Option B below requires Python `>= 3.11` and Node.js `>= 20` instead of Docker.)*

### Step 1 — Start the Server & Admin Console (Choose Option A or Option B)

#### Option A — Docker Compose (Recommended Single-Command Setup)

Starts PostgreSQL 16 (`db`), the FastAPI backend (`api` on port `8000`), and the Nginx Admin Console (`console` on port `3000`):

```bash
# Linux/macOS:
cp .env.example .env

# Windows PowerShell:
Copy-Item .env.example .env

docker compose up --build -d
```

> `.env.example` already includes working default `EXTENSION_API_KEY` and `ADMIN_API_KEY` values so the stack works immediately on first boot. Generating custom random keys in **Configure** below is recommended for production deployments, but optional for quick evaluation.

- API health check: `http://localhost:8000/health`
- API docs (OpenAPI): `http://localhost:8000/docs`
- Admin Console: `http://localhost:3000`
- **Next:** Install the Chrome extension in **Step 2** below so links are protected in your browser.

> Note: `docker-compose.yml` defaults `api` to the local `db` container for clean installs. To use Neon DB inside Docker instead, set `LOCAL_DATABASE_URL` to your `DATABASE_URL` when running `docker compose up --build -d`.

#### Option B — Non-Docker Local Development (Python + Node)

Requirements: Python `>= 3.11`, Node.js `>= 20`, and either PostgreSQL or local SQLite (`DATABASE_URL=sqlite:///./sentinel.db` in `.env` for instant zero-database setup).

**1. Backend API:**

```bash
# Linux/macOS:
cp .env.example .env

# Windows PowerShell:
Copy-Item .env.example .env
```

*(If you do not have PostgreSQL running locally, set `DATABASE_URL=sqlite:///./sentinel.db` inside `.env`.)*

```bash
python -m venv .venv
# Linux/macOS: source .venv/bin/activate
# Windows PowerShell: .venv\Scripts\Activate.ps1
pip install -e ".[dev]"
uvicorn app.main:app --app-dir server --port 8000
```

On first boot against an empty database, FastAPI automatically creates all tables, builds composite indexes, loads `models/phishing_model.joblib`, registers the active model in `model_versions`, and seeds sample Allow/Block list rules.

**2. Admin Console:**

```bash
cd client
npm install
npm run dev
```

Open `http://localhost:5173`.

### Step 2 — Install the Chromium Browser Extension (Required)

1. Open `chrome://extensions` (or `edge://extensions`) in your browser and enable **Developer mode**.
2. Click **Load unpacked** and select the `extension/` folder inside the repository (or extract `sentinel-extension-v1.0.2.zip` and select that extracted folder).
3. Proceed to **Configure -> 2. Connect the Chrome Extension** below to link the extension to your running Sentinel server.

---

## Configure

### 1. Create and Populate `.env`

Copy `.env.example` to `.env` in the repository root:

```bash
# Linux/macOS:
cp .env.example .env

# Windows PowerShell:
Copy-Item .env.example .env
```

*(Optional for local evaluation — default keys in `.env.example` already work; recommended for production)* Generate strong random API keys and place them in `.env`:

```bash
python -c "import secrets; print('EXTENSION_API_KEY=' + secrets.token_urlsafe(24)); print('ADMIN_API_KEY=' + secrets.token_urlsafe(24))"
```

Update `.env`:
- `EXTENSION_API_KEY` — shared key used by the Chrome extension (`X-API-Key`).
- `ADMIN_API_KEY` — privileged key used only in the Admin Console (`X-API-Key`).
- `DATABASE_URL` — PostgreSQL/Neon connection string (Docker uses `db` automatically, or set `sqlite:///./sentinel.db` for standalone local testing without Postgres).

### 2. Connect the Chrome Extension

1. Right-click the **Sentinel** extension icon and choose **Options** (or click **Open Options** inside the popup).
2. Enter:
   - **Server URL**: `http://127.0.0.1:8000` (or your deployed API base URL).
   - **Extension API Key**: exact `EXTENSION_API_KEY` from `.env`.
   - **Employee Email / ID** *(optional)*: e.g. `alex@company.com`.
3. Click **Save Settings** — Sentinel verifies `/health` and `/api/check/policy`, locks the fields, syncs Allow/Block policy rules locally, and displays **Active · 127.0.0.1:8000**.
4. Click **Test Connection** anytime to verify live server connectivity without creating synthetic entries in Verdict History.

---

## Use

### 1. Sign into the Admin Console
- Open `http://localhost:3000` (Docker) or `http://localhost:5173` (local dev) and enter your `ADMIN_API_KEY`.
- The key stays strictly in React memory (`AuthContext`) until you click **Sign Out** or close/refresh the tab.

### 2. Verify IT Policy Blocks vs. ML Phishing Warnings
- **Block List Policy Test (`iana.org`):**
  1. In **Allow & Block Lists**, add `iana.org` as **Block (Unsafe)** (`Domain` scope).
  2. Visit `https://iana.org/` in Chrome. Chrome redirects immediately before page load to Sentinel's warning screen showing **Blocked by IT Policy** with **no bypass option**.
- **ML Phishing Detection Test:**
  1. Visit `http://paypa1-secure-verification.xyz/webapps/mpp/signin` (ensure it is not on your Allow/Block lists).
  2. Sentinel blocks navigation with **Phishing Detected**, plain-English SHAP reasons, **Report a False Positive**, and a collapsed **Show advanced options** link (`Proceed anyway (unsafe)` for a 15-second single-URL bypass).
- **Direct API Test (`POST /api/check` via `curl`):**
  Test any arbitrary new URL directly from your terminal using `EXTENSION_API_KEY` from `.env` (default `.env.example` key shown below) to receive the verdict, confidence score, and plain-English SHAP reasons:
  ```bash
  # Linux/macOS:
  curl -s -X POST http://127.0.0.1:8000/api/check \
    -H "Content-Type: application/json" \
    -H "X-API-Key: replace-with-random-extension-api-key" \
    -d '{"url": "http://paypa1-secure-verification.xyz/webapps/mpp/signin", "user_id": "reviewer@company.com"}'

  # Windows PowerShell (uses curl.exe):
  curl.exe -s -X POST http://127.0.0.1:8000/api/check -H "Content-Type: application/json" -H "X-API-Key: replace-with-random-extension-api-key" -d "{\"url\": \"http://paypa1-secure-verification.xyz/webapps/mpp/signin\", \"user_id\": \"reviewer@company.com\"}"
  ```

### 3. Inspect Verdict History & Approve Staff Reports
- Open **Verdict History** to filter checks by verdict (`Safe` / `Phishing`), source (`ML Model`, `Allow List`, `Block List`, `Cache`), or URL/domain/user search, and expand any row to view plain-English detection reasons.
- Open **Staff Reports** to review employee false-positive submissions and click **Approve & Allow** (promotes the domain onto the Allow List and marks the report resolved) or **Dismiss**.

### 4. Retrain & Activate a New Model Version
- In **Models & Metrics**, once resolved reports or URL-scoped rules provide new verified feedback, click **Retrain Model** (or run the CLI below) to train a gated candidate model, compare metrics side by side, and click **Activate**.
- **Offline End-to-End Training & Evaluation (`data/sample/`):**
  ```bash
  # Option A — Docker Compose (Linux/macOS/Windows):
  docker compose exec -e PYTHONPATH=server api python -m ml_pipeline.retrain --sample --dry-run

  # Option B — Local Python venv (Linux/macOS):
  PYTHONPATH=server python -m ml_pipeline.retrain --sample --dry-run

  # Option B — Local Python venv (Windows PowerShell):
  $env:PYTHONPATH="server"; python -m ml_pipeline.retrain --sample --dry-run
  ```
- **Live Feed + Staff Feedback Retraining:**
  ```bash
  # Option A — Docker Compose (Linux/macOS/Windows):
  docker compose exec -e PYTHONPATH=server api python -m ml_pipeline.retrain --fetch-feeds --include-resolved-reports

  # Option B — Local Python venv (Linux/macOS):
  PYTHONPATH=server python -m ml_pipeline.retrain --fetch-feeds --include-resolved-reports

  # Option B — Local Python venv (Windows PowerShell):
  $env:PYTHONPATH="server"; python -m ml_pipeline.retrain --fetch-feeds --include-resolved-reports
  ```

Useful CLI flags: `--dry-run`, `--sample`, `--min-f1 0.92`, `--yes`.

---

## Troubleshoot

- **Server unreachable / Port `8000` already in use:**
  - Check what process owns port `8000` (`netstat -ano | findstr :8000` on Windows, `lsof -i :8000` on macOS/Linux) and stop the stale server, or run Uvicorn on another port (`--port 8001`) and update the extension **Server URL** + `CORS_ORIGINS`.
- **`401 Unauthorized` / "That Extension API Key wasn't recognized":**
  - Verify `EXTENSION_API_KEY` (for the extension) vs. `ADMIN_API_KEY` (for the Admin Console) in `.env` have no trailing spaces and restart the FastAPI server after editing `.env`.
- **`http://127.0.0.1:8000` vs. `http://localhost:8000` mismatch (CORS or Offline status):**
  - Chrome treats `127.0.0.1` and `localhost` as distinct origins. Confirm your Admin Console origin appears in `CORS_ORIGINS` in `.env` (default includes `http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000`) and use `http://127.0.0.1:8000` consistently in Extension Options.
- **Resetting Docker Containers & Database Volumes:**
  - If the PostgreSQL schema or seeded data needs a clean slate:
    ```bash
    docker compose down -v
    docker compose up --build -d
    ```

---

## Uninstall

1. **Stop and remove Docker containers, networks, and database volumes** (if installed via Docker):
   ```bash
   docker compose down -v
   ```
   *(If running locally without Docker, stop the Uvicorn and Vite terminals and delete any local `sentinel*.db` file.)*
2. **Remove the Chrome extension:**
   - Open `chrome://extensions`, locate **Sentinel**, and click **Remove**.
3. **Remove local project files:**
   ```bash
   # Linux/macOS:
   cd .. && rm -rf Sentinel

   # Windows PowerShell:
   Set-Location ..; Remove-Item -Recurse -Force Sentinel
   ```

---

## API Endpoints

| Method | Path | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | Public | Returns service health, `model_loaded`, `model_version`, and `db_connected`. |
| `GET` | `/api/check/policy` | Staff or Admin | Returns active `model_version` and Allow/Block rules for extension DNR sync. |
| `POST` | `/api/check` | Staff or Admin | Evaluates `{ "url", "user_id" }` (`Allow -> Block -> Cache -> ML+SHAP`). |
| `GET` | `/api/lists` | Admin | Lists Allow/Block entries (optional `?list_type=allow\|block`). |
| `POST` | `/api/lists` | Admin | Creates a domain or URL override rule and invalidates matching cache rows. |
| `DELETE` | `/api/lists/{list_id}` | Admin | Deletes an override rule and invalidates matching cache rows. |
| `GET` | `/api/verdicts` | Admin | Single-query paginated verdict log (`limit`, `offset`, `verdict`, `source`, `search`). |
| `GET` | `/api/verdicts/stats` | Admin | KPI totals, open reports count, and top flagged phishing domains. |
| `POST` | `/api/reports` | Staff or Admin | Submits a false-positive report from the extension warning page. |
| `GET` | `/api/reports` | Admin | Lists false-positive reports (`?status=open\|resolved\|dismissed`, `?q=...`). |
| `PATCH` | `/api/reports/{report_id}` | Admin | Resolves or dismisses a report; optionally promotes domain/URL to Allow List. |
| `GET` | `/api/models` | Admin | Lists registered ML model versions and held-out metrics. |
| `POST` | `/api/models/retrain` | Admin | Triggers asynchronous candidate retraining (`GET /api/models/retrain/status`). |
| `POST` | `/api/models/{id}/activate` | Admin | Activates a trained model version and reloads the in-memory predictor. |

## Verification

```bash
python -m ruff check server tests
python -m pytest -v
npm --prefix client run build
```
