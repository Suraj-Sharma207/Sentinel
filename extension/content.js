(() => {
  "use strict";

  const IGNORED_PROTOCOLS = new Set(["mailto:", "tel:", "javascript:", "data:", "blob:", "about:"]);
  const WRAPPER_PARAMS = ["q", "url", "u", "dest", "destination", "redirect", "target"];

  let hasConfig = false;

  function syncConfigFromStorage() {
    chrome.storage.local.get(["serverUrl", "apiKey"], (stored) => {
      if (chrome.runtime.lastError || !stored) {
        hasConfig = false;
        return;
      }
      hasConfig = Boolean(
        String(stored.serverUrl || "").trim() && String(stored.apiKey || "").trim()
      );
    });
  }

  syncConfigFromStorage();

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (changes.serverUrl || changes.apiKey) {
      syncConfigFromStorage();
    }
  });

  function isSamePageHashJump(parsed) {
    return (
      parsed.origin === window.location.origin &&
      parsed.pathname === window.location.pathname &&
      parsed.search === window.location.search &&
      Boolean(parsed.hash)
    );
  }

  function extractWrappedExternalUrl(parsed) {
    for (const key of WRAPPER_PARAMS) {
      const candidate = parsed.searchParams.get(key);
      if (!candidate) continue;
      try {
        const inner = new URL(candidate);
        if (
          (inner.protocol === "http:" || inner.protocol === "https:") &&
          inner.origin !== window.location.origin
        ) {
          return inner;
        }
      } catch {
        // Ignore non-URL parameter values.
      }
    }
    return null;
  }

  document.addEventListener(
    "click",
    (event) => {
      if (!hasConfig) {
        return;
      }
      if (event.defaultPrevented || event.button !== 0) {
        return;
      }
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
        return;
      }

      const target = event.target;
      if (!(target instanceof Element)) {
        return;
      }
      const anchor = target.closest("a[href]");
      if (!anchor || anchor.hasAttribute("download")) {
        return;
      }

      const rawHref = anchor.getAttribute("href");
      if (!rawHref || rawHref.startsWith("#")) {
        return;
      }

      let parsed;
      try {
        parsed = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }

      if (IGNORED_PROTOCOLS.has(parsed.protocol)) {
        return;
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return;
      }
      if (isSamePageHashJump(parsed)) {
        return;
      }

      let urlToCheck = parsed.href;
      if (parsed.origin === window.location.origin) {
        const wrappedExternal = extractWrappedExternalUrl(parsed);
        if (!wrappedExternal) {
          return;
        }
        urlToCheck = wrappedExternal.href;
      }

      const navigateHref = parsed.href;
      const openInNewTab = anchor.getAttribute("target") === "_blank";

      event.preventDefault();
      event.stopPropagation();

      chrome.runtime.sendMessage(
        {
          type: "CHECK_URL",
          url: urlToCheck,
          navigateUrl: navigateHref,
          openInNewTab,
        },
        (response) => {
          if (chrome.runtime.lastError || !response) {
            if (openInNewTab) {
              window.open(navigateHref, "_blank", "noopener");
            } else {
              window.location.assign(navigateHref);
            }
            return;
          }
          if (response.action === "block") {
            return;
          }
          if (response.action === "allow" && !openInNewTab) {
            window.location.assign(navigateHref);
          }
        }
      );
    },
    true
  );
})();
