(() => {
  "use strict";

  const DEFAULT_SERVER_URL = "http://127.0.0.1:8000";

  const statusPill = document.getElementById("statusPill");
  const statusDot = document.getElementById("statusDot");
  const statusPillText = document.getElementById("statusPillText");
  const form = document.getElementById("options-form");
  const serverUrlInput = document.getElementById("server-url");
  const apiKeyInput = document.getElementById("api-key");
  const apiKeyHelper = document.getElementById("api-key-helper");
  const userIdInput = document.getElementById("user-id");
  const btnToggleKey = document.getElementById("btn-toggle-key");
  const iconEye = document.getElementById("icon-eye");
  const iconEyeOff = document.getElementById("icon-eye-off");
  const actionFeedback = document.getElementById("actionFeedback");
  const btnSave = document.getElementById("btn-save");
  const btnTest = document.getElementById("btn-test");
  const btnDisconnect = document.getElementById("btn-disconnect");

  let isConnectedMode = false;
  let connectedHost = "";
  let savedKeyLast4 = "";
  let serverReachable = true;
  let isSaving = false;

  function parseHttpUrl(rawUrl) {
    const cleaned = (rawUrl || "").trim().replace(/\/+$/, "");
    if (!cleaned) return null;
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return null;
      }
      return { normalized: cleaned, host: parsed.host };
    } catch {
      return null;
    }
  }

  function showActionFeedback(message, kind) {
    actionFeedback.textContent = message;
    actionFeedback.className = `banner banner--${kind}`;
  }

  function hideActionFeedback() {
    actionFeedback.textContent = "";
    actionFeedback.className = "banner hidden";
  }

  function setKeyVisibility(visible) {
    apiKeyInput.type = visible ? "text" : "password";
    btnToggleKey.setAttribute(
      "aria-label",
      visible ? "Hide extension key" : "Show extension key"
    );
    iconEye.classList.toggle("hidden", visible);
    iconEyeOff.classList.toggle("hidden", !visible);
  }

  function syncEyeToggle() {
    const showButton = !isConnectedMode && apiKeyInput.value.length > 0;
    btnToggleKey.classList.toggle("hidden", !showButton);
    if (!showButton) {
      setKeyVisibility(false);
    }
  }

  function forceMaskKey() {
    setKeyVisibility(false);
    syncEyeToggle();
  }

  function syncSetupSaveButton() {
    if (isConnectedMode || isSaving) {
      btnSave.disabled = true;
      return;
    }
    const hasServerUrl = serverUrlInput.value.trim().length > 0;
    const hasApiKey = apiKeyInput.value.trim().length > 0;
    btnSave.disabled = !(hasServerUrl && hasApiKey);
  }

  function renderStatusPill() {
    if (!isConnectedMode || !connectedHost) {
      statusPill.className = "status-pill status-pill--warning";
      statusDot.className = "status-dot status-dot--warning";
      statusPillText.textContent = "Setup required";
      return;
    }

    if (serverReachable) {
      statusPill.className = "status-pill status-pill--safe";
      statusDot.className = "status-dot status-dot--safe";
      statusPillText.textContent = `Active · ${connectedHost}`;
    } else {
      statusPill.className = "status-pill status-pill--danger";
      statusDot.className = "status-dot status-dot--danger";
      statusPillText.textContent = `Offline · ${connectedHost}`;
    }
  }

  function setFieldsLocked(locked) {
    serverUrlInput.disabled = locked;
    serverUrlInput.readOnly = locked;
    apiKeyInput.disabled = locked;
    apiKeyInput.readOnly = locked;
    userIdInput.disabled = locked;
    userIdInput.readOnly = locked;
  }

  function enterLockedMode({ serverUrl, host, last4, userId, reachable = true }) {
    isConnectedMode = true;
    connectedHost = host;
    savedKeyLast4 = last4 || "";
    serverReachable = reachable;

    serverUrlInput.value = serverUrl;
    apiKeyInput.value = "";
    userIdInput.value = userId || "";

    setFieldsLocked(true);
    forceMaskKey();
    apiKeyInput.placeholder = savedKeyLast4 ? `••••${savedKeyLast4} (active)` : "•••• (active)";
    apiKeyHelper.textContent = "Disconnect the extension below to change your server or API key.";

    btnSave.classList.add("hidden");
    btnDisconnect.classList.remove("hidden");
    renderStatusPill();
    syncSetupSaveButton();
  }

  function enterSetupMode({ serverUrl = DEFAULT_SERVER_URL } = {}) {
    isConnectedMode = false;
    connectedHost = "";
    savedKeyLast4 = "";
    serverReachable = false;

    setFieldsLocked(false);
    serverUrlInput.value = serverUrl || DEFAULT_SERVER_URL;
    apiKeyInput.value = "";
    userIdInput.value = "";

    forceMaskKey();
    apiKeyInput.placeholder = "Paste your Sentinel extension key";
    apiKeyHelper.textContent = "Provided by your IT administrator.";
    userIdInput.placeholder = "you@company.com or Staff ID";

    btnSave.classList.remove("hidden");
    btnDisconnect.classList.add("hidden");
    renderStatusPill();
    syncSetupSaveButton();
  }

  function sendRuntimeMessage(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (response) => {
          void chrome.runtime.lastError;
          resolve(response || null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  function syncBadge() {
    sendRuntimeMessage({ type: "SYNC_BADGE" });
  }

  async function readStoredApiKey() {
    const stored = await chrome.storage.local.get(["apiKey"]);
    return (stored.apiKey || "").trim();
  }

  async function ensureExtensionClientId() {
    const stored = await chrome.storage.local.get(["extensionClientId"]);
    let clientId = String(stored.extensionClientId || "").trim();
    if (!clientId) {
      clientId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `ext-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      await chrome.storage.local.set({ extensionClientId: clientId }).catch(() => {});
    }
    return clientId;
  }

  async function verifyCredentials(normalizedUrl, apiKey) {
    try {
      const healthResp = await fetch(`${normalizedUrl}/health`);
      if (healthResp.status >= 500) {
        return {
          ok: false,
          kind: "server_error",
          message:
            "Sentinel is temporarily unavailable. Please try again in a moment or contact IT support.",
        };
      }
      if (!healthResp.ok) {
        return {
          ok: false,
          kind: "unreachable",
          message:
            "Couldn't connect to Sentinel. Check your Server URL and network connection, or contact your IT administrator.",
        };
      }

      const healthData = await healthResp.json().catch(() => null);
      const clientId = await ensureExtensionClientId();
      const policyResp = await fetch(`${normalizedUrl}/api/check/policy`, {
        method: "GET",
        headers: {
          "X-API-Key": apiKey,
          "X-Client-ID": clientId,
        },
      });

      if (policyResp.status === 401 || policyResp.status === 403) {
        return {
          ok: false,
          kind: "unauthorized",
          message:
            "That Extension API Key wasn't recognized. Double-check the key or ask your IT administrator.",
        };
      }

      if (policyResp.status >= 500) {
        return {
          ok: false,
          kind: "server_error",
          message:
            "Sentinel is temporarily unavailable. Please try again in a moment or contact IT support.",
        };
      }

      if (!policyResp.ok) {
        return {
          ok: false,
          kind: "unreachable",
          message:
            "Couldn't connect to Sentinel. Check your Server URL and network connection, or contact your IT administrator.",
        };
      }

      const policyData = await policyResp.json().catch(() => null);
      const version =
        (healthData && healthData.model_version) ||
        (policyData && policyData.model_version) ||
        "";
      return {
        ok: true,
        version,
      };
    } catch {
      return {
        ok: false,
        kind: "unreachable",
        message:
          "Couldn't connect to Sentinel. Check your Server URL and network connection, or contact your IT administrator.",
      };
    }
  }

  async function probeConnectedStatus(normalizedUrl, storedKey) {
    const result = await verifyCredentials(normalizedUrl, storedKey);
    if (!isConnectedMode) return;

    serverReachable = result.ok;
    renderStatusPill();

    if (!result.ok) {
      showActionFeedback(result.message, "danger");
    } else {
      if (result.version) {
        sendRuntimeMessage({ type: "CHECK_MODEL_VERSION", modelVersion: result.version });
      }
      if (actionFeedback.classList.contains("banner--danger")) {
        hideActionFeedback();
      }
    }
  }

  async function loadSettings() {
    const stored = await chrome.storage.local.get(["serverUrl", "apiKey", "userId"]);
    const storedKey = (stored.apiKey || "").trim();
    const initialServerUrl =
      stored.serverUrl === undefined
        ? DEFAULT_SERVER_URL
        : String(stored.serverUrl || "").trim().replace(/\/+$/, "");
    const parsedUrl = parseHttpUrl(initialServerUrl);
    const storedUserId = (stored.userId || "").trim();

    if (storedKey && parsedUrl) {
      enterLockedMode({
        serverUrl: parsedUrl.normalized,
        host: parsedUrl.host,
        last4: storedKey.slice(-4),
        userId: storedUserId,
        reachable: true,
      });
      await probeConnectedStatus(parsedUrl.normalized, storedKey);
    } else {
      enterSetupMode({
        serverUrl: initialServerUrl || DEFAULT_SERVER_URL,
      });
    }
  }

  async function handleSaveSettings() {
    if (isConnectedMode || isSaving) return;
    hideActionFeedback();

    const parsedUrl = parseHttpUrl(serverUrlInput.value);
    if (!parsedUrl) {
      showActionFeedback("Enter a valid Server URL starting with http:// or https://.", "danger");
      return;
    }

    const apiKey = apiKeyInput.value.trim();
    if (!apiKey) {
      showActionFeedback("Enter the Extension API Key provided by your IT administrator.", "danger");
      return;
    }

    const userId = userIdInput.value.trim();

    isSaving = true;
    btnSave.disabled = true;
    btnSave.textContent = "Connecting...";
    btnTest.disabled = true;

    try {
      const result = await verifyCredentials(parsedUrl.normalized, apiKey);
      if (!result.ok) {
        showActionFeedback(result.message, "danger");
        return;
      }

      await chrome.storage.local.set({
        serverUrl: parsedUrl.normalized,
        apiKey,
        userId,
      });
      await chrome.storage.local.remove("setupRequired");
      syncBadge();
      await sendRuntimeMessage({ type: "SYNC_POLICY" });

      enterLockedMode({
        serverUrl: parsedUrl.normalized,
        host: parsedUrl.host,
        last4: apiKey.slice(-4),
        userId,
        reachable: true,
      });
      showActionFeedback("Settings saved. Fields are now locked.", "safe");
    } finally {
      isSaving = false;
      btnSave.textContent = "Save Settings";
      btnTest.disabled = false;
      syncSetupSaveButton();
    }
  }

  btnToggleKey.addEventListener("mousedown", (event) => {
    event.preventDefault();
  });

  btnToggleKey.addEventListener("click", () => {
    if (isConnectedMode || apiKeyInput.value.length === 0) return;
    setKeyVisibility(apiKeyInput.type === "password");
  });

  apiKeyInput.addEventListener("input", () => {
    syncEyeToggle();
    syncSetupSaveButton();
  });

  apiKeyInput.addEventListener("blur", () => {
    forceMaskKey();
  });

  serverUrlInput.addEventListener("input", syncSetupSaveButton);
  userIdInput.addEventListener("input", syncSetupSaveButton);

  btnSave.addEventListener("click", handleSaveSettings);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    handleSaveSettings();
  });

  btnTest.addEventListener("click", async () => {
    hideActionFeedback();
    const parsedUrl = parseHttpUrl(serverUrlInput.value);
    if (!parsedUrl) {
      showActionFeedback("Enter a valid Server URL starting with http:// or https://.", "danger");
      return;
    }

    const keyToTest = isConnectedMode
      ? await readStoredApiKey()
      : apiKeyInput.value.trim();

    if (!keyToTest) {
      showActionFeedback("Enter the Extension API Key provided by your IT administrator.", "danger");
      return;
    }

    btnTest.disabled = true;
    btnTest.textContent = "Testing...";

    try {
      const result = await verifyCredentials(parsedUrl.normalized, keyToTest);

      if (isConnectedMode) {
        serverReachable = result.ok;
        renderStatusPill();
      }

      if (!result.ok) {
        showActionFeedback(result.message, "danger");
        return;
      }

      showActionFeedback(
        result.version
          ? `Connected to Sentinel · Active model ${result.version}`
          : "Connected to Sentinel server.",
        "safe"
      );
    } finally {
      btnTest.disabled = false;
      btnTest.textContent = "Test Connection";
    }
  });

  btnDisconnect.addEventListener("click", async () => {
    await chrome.storage.local.remove(["apiKey", "userId", "setupRequired"]);
    syncBadge();
    await sendRuntimeMessage({ type: "CLEAR_CACHES" });

    const currentUrl =
      parseHttpUrl(serverUrlInput.value)?.normalized || DEFAULT_SERVER_URL;
    enterSetupMode({ serverUrl: currentUrl });
    showActionFeedback("Extension disconnected. Enter new credentials to reconnect.", "info");
  });

  loadSettings();
})();
