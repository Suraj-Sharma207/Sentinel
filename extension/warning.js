(() => {
  "use strict";

  const blockedUrlEl = document.getElementById("blocked-url");
  const blockedDomainEl = document.getElementById("blocked-domain");
  const warningBadgeEl = document.getElementById("warning-badge");
  const policyReasonEl = document.getElementById("policy-reason");
  const reasonsListEl = document.getElementById("reasons-list");
  const btnBack = document.getElementById("btn-back");
  const btnToggleReport = document.getElementById("btn-toggle-report");

  const reportDrawer = document.getElementById("report-drawer");
  const reporterDisplay = document.getElementById("reporter-display");
  const reportForm = document.getElementById("report-form");
  const reportNoteInput = document.getElementById("report-note");
  const reportFeedback = document.getElementById("report-feedback");
  const btnSubmitReport = document.getElementById("btn-submit-report");
  const btnCancelReport = document.getElementById("btn-cancel-report");

  const advancedWrap = document.getElementById("advanced-options-wrap");
  const btnAdvancedToggle = document.getElementById("btn-advanced-toggle");
  const btnProceed = document.getElementById("btn-proceed");

  let activeVerdict = null;
  let blockedUrl = "";
  let configuredUserId = "";
  let reportSent = false;

  function extractDomain(rawUrl) {
    try {
      return new URL(rawUrl).hostname.toLowerCase();
    } catch {
      return "";
    }
  }

  function showFeedback(text, kind) {
    reportFeedback.textContent = text;
    reportFeedback.className = `banner banner--${kind}`;
  }

  function hideFeedback() {
    reportFeedback.textContent = "";
    reportFeedback.className = "banner hidden";
  }

  function closeOrNavigateBack() {
    const hasSafeHistory =
      window.history.length > 1 &&
      !String(document.referrer || "").startsWith("chrome-extension://");

    if (hasSafeHistory) {
      window.history.back();
      return;
    }

    if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.getCurrent) {
      chrome.tabs.getCurrent((tab) => {
        if (tab && typeof tab.id === "number") {
          chrome.tabs.remove(tab.id);
        } else {
          window.location.replace("about:blank");
        }
      });
    } else {
      window.location.replace("about:blank");
    }
  }

  function extractParamUrl(rawSearch, rawHash, fallbackParam) {
    const urlMarker = "&url=";
    const idx = rawSearch.indexOf(urlMarker);
    if (idx !== -1) {
      const extracted = rawSearch.slice(idx + urlMarker.length) + (rawHash || "");
      if (extracted.startsWith("http://") || extracted.startsWith("https://")) {
        return extracted;
      }
      try {
        const decoded = decodeURIComponent(extracted);
        if (decoded.startsWith("http://") || decoded.startsWith("https://")) {
          return decoded;
        }
      } catch {
        // Keep fallbackParam if decoding fails.
      }
    }
    return (fallbackParam || "").trim();
  }

  async function init() {
    const params = new URLSearchParams(window.location.search);
    const data = await chrome.storage.local.get(["lastBlockedVerdict", "userId"]);
    const storedVerdict = data.lastBlockedVerdict || null;
    configuredUserId = (data.userId || "").trim();

    reporterDisplay.textContent = configuredUserId
      ? `Reporting as ${configuredUserId}`
      : "Submitting anonymously";

    const paramUrl = extractParamUrl(
      window.location.search,
      window.location.hash,
      params.get("url")
    );
    const paramSource = (params.get("source") || "").trim();
    const paramDomain = (params.get("domain") || "").trim();
    const alreadyLogged = params.has("logged");

    if (
      storedVerdict &&
      (!paramUrl || storedVerdict.original_clicked_url === paramUrl || storedVerdict.url === paramUrl)
    ) {
      activeVerdict = storedVerdict;
    } else if (paramUrl) {
      activeVerdict = {
        url: paramUrl,
        normalized_url: paramUrl,
        domain: paramDomain || extractDomain(paramUrl),
        source: paramSource || "ml_model",
      };
    }

    if (!activeVerdict) {
      blockedUrlEl.textContent = "No blocked link details found.";
      blockedDomainEl.textContent = "unknown";
      btnToggleReport.disabled = true;
      advancedWrap.classList.add("hidden");
      return;
    }

    blockedUrl =
      activeVerdict.original_clicked_url ||
      activeVerdict.url ||
      activeVerdict.normalized_url ||
      "";
    const domain = activeVerdict.domain || extractDomain(blockedUrl) || "unknown";
    const isPolicyBlock = (activeVerdict.source || paramSource) === "block_list";

    blockedUrlEl.textContent = blockedUrl || "Unknown URL";
    blockedDomainEl.textContent = domain;

    if (isPolicyBlock) {
      warningBadgeEl.textContent = "Blocked by IT Policy";
      policyReasonEl.textContent = `Access to ${domain} is restricted by your organization's security policy.`;
      policyReasonEl.classList.remove("hidden");
      reasonsListEl.classList.add("hidden");
      advancedWrap.classList.add("hidden");

      if (!alreadyLogged && blockedUrl) {
        chrome.runtime.sendMessage({ type: "LOG_POLICY_BLOCK", url: blockedUrl }, (resp) => {
          void chrome.runtime.lastError;
          if (resp && resp.ok && resp.verdict) {
            activeVerdict = {
              ...resp.verdict,
              original_clicked_url: blockedUrl,
            };
          }
        });
      }
    } else {
      warningBadgeEl.textContent = "Phishing Detected";
      policyReasonEl.classList.add("hidden");
      reasonsListEl.classList.remove("hidden");
      if (Array.isArray(activeVerdict.reasons) && activeVerdict.reasons.length > 0) {
        reasonsListEl.replaceChildren();
        for (const reason of activeVerdict.reasons) {
          const li = document.createElement("li");
          li.textContent = reason;
          reasonsListEl.appendChild(li);
        }
      }
      advancedWrap.classList.remove("hidden");
    }
  }

  btnBack.addEventListener("click", closeOrNavigateBack);

  btnToggleReport.addEventListener("click", () => {
    if (reportSent || !activeVerdict) return;
    hideFeedback();
    const isOpening = reportDrawer.classList.contains("hidden");
    reportDrawer.classList.toggle("hidden");
    if (isOpening) {
      reportNoteInput.focus();
    }
  });

  btnCancelReport.addEventListener("click", () => {
    hideFeedback();
    reportDrawer.classList.add("hidden");
  });

  btnAdvancedToggle.addEventListener("click", () => {
    const isExpanded = !btnProceed.classList.contains("hidden");
    btnProceed.classList.toggle("hidden", isExpanded);
    btnAdvancedToggle.setAttribute("aria-expanded", String(!isExpanded));
    btnAdvancedToggle.textContent = isExpanded
      ? "Show advanced options"
      : "Hide advanced options";
  });

  btnProceed.addEventListener("click", () => {
    if (!activeVerdict || !blockedUrl) return;
    if ((activeVerdict.source || "") === "block_list") return;

    chrome.runtime.sendMessage({ type: "ALLOW_ONCE", url: blockedUrl }, () => {
      void chrome.runtime.lastError;
      window.location.replace(blockedUrl);
    });
  });

  reportForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!activeVerdict || !blockedUrl || reportSent) return;
    hideFeedback();

    const reason = reportNoteInput.value.trim();
    const reportedBy = configuredUserId || "anonymous";

    btnSubmitReport.disabled = true;
    btnSubmitReport.textContent = "Submitting...";

    chrome.runtime.sendMessage(
      {
        type: "SUBMIT_REPORT",
        payload: {
          verdict_id: activeVerdict.verdict_id || null,
          normalized_url: activeVerdict.normalized_url || blockedUrl,
          reported_by: reportedBy,
          reason,
        },
      },
      (response) => {
        btnSubmitReport.disabled = false;
        btnSubmitReport.textContent = "Submit Report";

        if (chrome.runtime.lastError || !response) {
          showFeedback(
            "Sentinel protection is offline. Check your connection or contact IT support.",
            "danger"
          );
          return;
        }
        if (!response.ok) {
          showFeedback(
            response.error ||
              "Couldn't send your report right now. Please try again or contact IT support.",
            "danger"
          );
          return;
        }

        reportSent = true;
        reportNoteInput.value = "";
        reportDrawer.classList.add("hidden");
        btnToggleReport.disabled = true;
        btnToggleReport.textContent = "Report Sent \u2713";
        btnToggleReport.className = "btn btn-reported";
      }
    );
  });

  init();
})();
