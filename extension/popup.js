(() => {
  "use strict";

  const protectionBadge = document.getElementById("protection-badge");
  const setupBanner = document.getElementById("popup-setup-banner");
  const healthLine = document.getElementById("health-line");
  const quickForm = document.getElementById("quick-check-form");
  const quickUrl = document.getElementById("quick-url");
  const btnScan = document.getElementById("btn-scan");
  const quickResult = document.getElementById("quick-result");
  const btnOptions = document.getElementById("btn-options");

  let settings = {
    serverUrl: "http://127.0.0.1:8000",
    apiKey: "",
    userId: "anonymous",
    extensionClientId: "",
  };

  async function init() {
    const stored = await chrome.storage.local.get([
      "serverUrl",
      "apiKey",
      "userId",
      "extensionClientId",
    ]);
    let extensionClientId = String(stored.extensionClientId || "").trim();
    if (!extensionClientId) {
      extensionClientId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `ext-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      chrome.storage.local.set({ extensionClientId }).catch(() => {});
    }
    settings = {
      serverUrl: (stored.serverUrl || "http://127.0.0.1:8000").replace(/\/+$/, ""),
      apiKey: (stored.apiKey || "").trim(),
      userId: (stored.userId || "").trim() || "anonymous",
      extensionClientId,
    };

    if (!settings.apiKey) {
      protectionBadge.textContent = "Setup Needed";
      protectionBadge.className = "pill pill--warning";
      setupBanner.classList.remove("hidden");
    }

    try {
      const resp = await fetch(`${settings.serverUrl}/health`);
      if (!resp.ok) {
        healthLine.textContent =
          "Sentinel is temporarily unavailable. Please try again or contact IT support.";
        return;
      }
      const health = await resp.json();
      healthLine.textContent =
        health.status === "ok"
          ? `Sentinel active (${health.model_version || "model ready"})`
          : "Sentinel protection is degraded. Contact IT support if issues persist.";
    } catch {
      healthLine.textContent =
        "Sentinel protection is offline. Check your connection or contact IT support.";
    }
  }

  quickForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!settings.apiKey) {
      quickResult.textContent = "Set your Extension API Key in Options first.";
      quickResult.className = "banner banner--warning";
      return;
    }

    btnScan.disabled = true;
    btnScan.textContent = "...";
    try {
      const resp = await fetch(`${settings.serverUrl}/api/check`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": settings.apiKey,
          ...(settings.extensionClientId ? { "X-Client-ID": settings.extensionClientId } : {}),
        },
        body: JSON.stringify({
          url: quickUrl.value.trim(),
          user_id: settings.userId,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        if (resp.status === 401 || resp.status === 403) {
          quickResult.textContent =
            "That Extension API Key wasn't recognized. Update it in Options or ask your IT administrator.";
        } else if (resp.status >= 500) {
          quickResult.textContent =
            "Sentinel is temporarily unavailable. Please try again in a moment or contact IT support.";
        } else {
          quickResult.textContent = data.detail || "Unable to scan that link right now.";
        }
        quickResult.className = "banner banner--danger";
        return;
      }

      const firstReason = Array.isArray(data.reasons) && data.reasons[0] ? ` ${data.reasons[0]}` : "";
      if (data.verdict === "phishing") {
        quickResult.textContent = `Blocked (${Math.round((data.confidence || 1) * 100)}% risk).${firstReason}`;
        quickResult.className = "banner banner--danger";
      } else {
        quickResult.textContent = `Safe (${data.source.replace("_", " ")}).${firstReason}`;
        quickResult.className = "banner banner--safe";
      }
    } catch {
      quickResult.textContent =
        "Sentinel protection is offline. Check your connection or contact IT support.";
      quickResult.className = "banner banner--danger";
    } finally {
      btnScan.disabled = false;
      btnScan.textContent = "Scan";
    }
  });

  btnOptions.addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
  });

  init();
})();
