"use strict";

const DEFAULT_SETTINGS = {
  serverUrl: "",
  apiKey: "",
  userId: "anonymous",
};

const BYPASS_TTL_MS = 15000;
const RECENT_ALLOW_TTL_MS = 10000;
const POLICY_LOG_DEDUP_MS = 5000;
const VERDICT_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_VERDICT_CACHE_ENTRIES = 250;
const POLICY_SYNC_ALARM = "sentinel-policy-sync";
const POLICY_SYNC_PERIOD_MINUTES = 2;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

const recentAllowed = new Map();
const recentPolicyLogs = new Map();
const inFlightPolicyLogs = new Set();
const inMemoryBypass = new Map();
const lastTabOrigin = new Map();
const lastTabBaseUrl = new Map();
const inFlightTabChecks = new Map();

function parseWebUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function getBaseUrl(parsed) {
  return `${parsed.origin}${parsed.pathname}${parsed.search}`;
}

function getHostPathKey(parsed) {
  return `${parsed.host}${parsed.pathname}${parsed.search}`;
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function shouldSkipUrl(rawUrl, serverUrl) {
  const parsed = parseWebUrl(rawUrl);
  if (!parsed) return true;
  if (LOCAL_HOSTS.has(parsed.hostname)) return true;

  const serverParsed = parseWebUrl(serverUrl);
  if (serverParsed && parsed.host === serverParsed.host) {
    return true;
  }
  return false;
}

function shouldSkipPolicyPattern(matchType, pattern, serverUrl) {
  const clean = String(pattern || "").trim().toLowerCase();
  if (!clean) return true;
  const serverParsed = parseWebUrl(serverUrl);
  const serverHost = serverParsed ? serverParsed.hostname.toLowerCase() : "";

  if (matchType === "domain") {
    if (LOCAL_HOSTS.has(clean)) return true;
    if (serverHost && (serverHost === clean || serverHost.endsWith(`.${clean}`))) {
      return true;
    }
    return false;
  }

  return shouldSkipUrl(clean, serverUrl);
}

function buildRegexFilter(matchType, pattern) {
  const clean = String(pattern || "").trim();
  if (!clean) return null;

  if (matchType === "domain") {
    const domain = clean.replace(/^\*\./, "").replace(/\.$/, "").toLowerCase();
    if (!domain) return null;
    return `^https?://([^/]+\\.)?${escapeRegex(domain)}(:\\d+)?(/.*)?$`;
  }

  const parsed = parseWebUrl(clean);
  if (!parsed) return null;
  if (parsed.pathname === "/" && !parsed.search) {
    return `^${escapeRegex(parsed.origin)}/?$`;
  }
  return `^${escapeRegex(getBaseUrl(parsed))}$`;
}

function buildDnrRules(rules, serverUrl) {
  const warningBase = chrome.runtime.getURL("warning.html");
  const dnrRules = [];
  let nextId = 1;

  for (const rule of rules || []) {
    if (!rule || (rule.list_type !== "allow" && rule.list_type !== "block")) {
      continue;
    }
    if (shouldSkipPolicyPattern(rule.match_type, rule.pattern, serverUrl)) {
      continue;
    }
    const regexFilter = buildRegexFilter(rule.match_type, rule.pattern);
    if (!regexFilter) continue;

    if (rule.list_type === "allow") {
      dnrRules.push({
        id: nextId++,
        priority: 2,
        action: { type: "allow" },
        condition: {
          regexFilter,
          resourceTypes: ["main_frame"],
          isUrlFilterCaseSensitive: false,
        },
      });
    } else {
      dnrRules.push({
        id: nextId++,
        priority: 1,
        action: {
          type: "redirect",
          redirect: {
            regexSubstitution: `${warningBase}?source=block_list&url=\\0`,
          },
        },
        condition: {
          regexFilter,
          resourceTypes: ["main_frame"],
          isUrlFilterCaseSensitive: false,
        },
      });
    }
  }

  return dnrRules;
}

async function clearDynamicPolicyRules() {
  if (!chrome.declarativeNetRequest) return;
  try {
    const existing = await chrome.declarativeNetRequest.getDynamicRules();
    const removeRuleIds = existing.map((rule) => rule.id);
    if (removeRuleIds.length > 0) {
      await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds });
    }
  } catch {
    // Ignore transient DNR cleanup errors.
  }
}

async function ensureModelVersionFresh(nextVersion) {
  if (!nextVersion || !chrome.storage || !chrome.storage.session) return;
  try {
    const { cachedModelVersion } = await chrome.storage.session.get(["cachedModelVersion"]);
    if (cachedModelVersion && cachedModelVersion !== nextVersion) {
      await chrome.storage.session.remove(["verdictCache"]);
    }
    if (cachedModelVersion !== nextVersion) {
      await chrome.storage.session.set({ cachedModelVersion: nextVersion });
    }
  } catch {
    // Ignore session storage errors cleanly.
  }
}

async function getCachedVerdict(rawUrl) {
  if (!chrome.storage || !chrome.storage.session) return null;
  const parsed = parseWebUrl(rawUrl);
  if (!parsed) return null;
  const key = getBaseUrl(parsed);

  try {
    const { verdictCache = {} } = await chrome.storage.session.get(["verdictCache"]);
    const entry = verdictCache[key];
    if (!entry || typeof entry.cachedAt !== "number") {
      return null;
    }
    if (Date.now() - entry.cachedAt >= VERDICT_CACHE_TTL_MS) {
      delete verdictCache[key];
      await chrome.storage.session.set({ verdictCache });
      return null;
    }
    return entry;
  } catch {
    return null;
  }
}

async function setCachedVerdict(rawUrl, data) {
  if (!chrome.storage || !chrome.storage.session || !data || !data.verdict) return;
  const parsed = parseWebUrl(rawUrl);
  if (!parsed) return;
  const key = getBaseUrl(parsed);
  const now = Date.now();

  try {
    if (data.model_version) {
      await ensureModelVersionFresh(data.model_version);
    }
    const { verdictCache = {} } = await chrome.storage.session.get(["verdictCache"]);
    verdictCache[key] = {
      verdict: data.verdict,
      source: data.source || "ml_model",
      domain: data.domain || parsed.hostname.toLowerCase(),
      reasons: Array.isArray(data.reasons) ? data.reasons : [],
      verdict_id: data.verdict_id || null,
      normalized_url: data.normalized_url || key,
      model_version: data.model_version || null,
      cachedAt: now,
    };

    const keys = Object.keys(verdictCache);
    for (const entryKey of keys) {
      if (now - Number(verdictCache[entryKey]?.cachedAt || 0) >= VERDICT_CACHE_TTL_MS) {
        delete verdictCache[entryKey];
      }
    }

    const remainingKeys = Object.keys(verdictCache);
    if (remainingKeys.length > MAX_VERDICT_CACHE_ENTRIES) {
      remainingKeys.sort(
        (a, b) => Number(verdictCache[a].cachedAt || 0) - Number(verdictCache[b].cachedAt || 0)
      );
      const excess = remainingKeys.length - MAX_VERDICT_CACHE_ENTRIES;
      for (let i = 0; i < excess; i += 1) {
        delete verdictCache[remainingKeys[i]];
      }
    }

    await chrome.storage.session.set({ verdictCache });
  } catch {
    // Ignore session storage quota/transient errors.
  }
}

async function clearSessionVerdictCache() {
  if (!chrome.storage || !chrome.storage.session) return;
  try {
    await chrome.storage.session.clear();
  } catch {
    // Ignore session storage errors.
  }
}

async function clearAllCachesAndRules() {
  recentAllowed.clear();
  recentPolicyLogs.clear();
  inFlightPolicyLogs.clear();
  inMemoryBypass.clear();
  lastTabOrigin.clear();
  lastTabBaseUrl.clear();
  inFlightTabChecks.clear();
  await Promise.allSettled([clearSessionVerdictCache(), clearDynamicPolicyRules()]);
}

function markRecentlyAllowed(rawUrl) {
  const parsed = parseWebUrl(rawUrl);
  if (!parsed) return;
  const now = Date.now();
  recentAllowed.set(getBaseUrl(parsed), now + RECENT_ALLOW_TTL_MS);

  if (recentAllowed.size > 200) {
    for (const [key, expiresAt] of recentAllowed.entries()) {
      if (now > expiresAt) {
        recentAllowed.delete(key);
      }
    }
  }
}

function isRecentlyAllowed(rawUrl) {
  const parsed = parseWebUrl(rawUrl);
  if (!parsed) return false;
  const key = getBaseUrl(parsed);
  const expiresAt = recentAllowed.get(key);
  if (!expiresAt) return false;
  if (Date.now() > expiresAt) {
    recentAllowed.delete(key);
    return false;
  }
  return true;
}

function generateClientId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `ext-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function getSettings() {
  const stored = await chrome.storage.local.get([
    "serverUrl",
    "apiKey",
    "userId",
    "extensionClientId",
  ]);
  const serverUrl = String(stored.serverUrl || DEFAULT_SETTINGS.serverUrl)
    .trim()
    .replace(/\/+$/, "");
  const apiKey = String(stored.apiKey || "").trim();
  const userId = String(stored.userId || "").trim() || DEFAULT_SETTINGS.userId;
  let extensionClientId = String(stored.extensionClientId || "").trim();
  if (!extensionClientId) {
    extensionClientId = generateClientId();
    chrome.storage.local.set({ extensionClientId }).catch(() => {});
  }
  return {
    serverUrl,
    apiKey,
    userId,
    extensionClientId,
    isConfigured: Boolean(serverUrl && apiKey),
  };
}

function markTemporaryBypass(targetUrl) {
  const expiresAt = Date.now() + BYPASS_TTL_MS;
  inMemoryBypass.set(targetUrl, expiresAt);
  const parsed = parseWebUrl(targetUrl);
  if (parsed) {
    inMemoryBypass.set(getHostPathKey(parsed), expiresAt);
  }
  markRecentlyAllowed(targetUrl);
}

async function isTemporarilyBypassed(targetUrl) {
  const now = Date.now();
  const parsedTarget = parseWebUrl(targetUrl);
  const memExact = inMemoryBypass.get(targetUrl);
  if (memExact && now <= memExact) {
    return true;
  }
  if (parsedTarget) {
    const memHostPath = inMemoryBypass.get(getHostPathKey(parsedTarget));
    if (memHostPath && now <= memHostPath) {
      return true;
    }
  }

  const { temporaryAllow } = await chrome.storage.local.get("temporaryAllow");
  if (!temporaryAllow || !temporaryAllow.url) {
    return false;
  }
  if (now > temporaryAllow.expiresAt) {
    await chrome.storage.local.remove("temporaryAllow");
    return false;
  }
  if (temporaryAllow.url === targetUrl) {
    return true;
  }

  const allowedParsed = parseWebUrl(temporaryAllow.url);
  if (allowedParsed && parsedTarget) {
    return getHostPathKey(allowedParsed) === getHostPathKey(parsedTarget);
  }
  return false;
}

async function syncBadgeState() {
  try {
    const { isConfigured } = await getSettings();
    if (!isConfigured) {
      await chrome.action.setBadgeText({ text: "!" });
      await chrome.action.setBadgeBackgroundColor({ color: "#d97706" });
    } else {
      await chrome.action.setBadgeText({ text: "" });
    }
  } catch {
    // Ignore transient service worker action availability issues.
  }
}

async function syncPolicyRules() {
  const settings = await getSettings();
  if (!settings.isConfigured) {
    await clearDynamicPolicyRules();
    return;
  }

  try {
    const resp = await fetch(`${settings.serverUrl}/api/check/policy`, {
      headers: {
        "X-API-Key": settings.apiKey,
        "X-Client-ID": settings.extensionClientId,
      },
    });
    if (!resp.ok) {
      if (resp.status === 401 || resp.status === 403) {
        await clearDynamicPolicyRules();
      }
      return;
    }

    const policy = await resp.json();
    if (policy && policy.model_version) {
      await ensureModelVersionFresh(policy.model_version);
    }

    if (chrome.declarativeNetRequest) {
      const existing = await chrome.declarativeNetRequest.getDynamicRules();
      const removeRuleIds = existing.map((rule) => rule.id);
      const addRules = buildDnrRules(policy && policy.rules ? policy.rules : [], settings.serverUrl);
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds,
        addRules,
      });
    }
  } catch {
    // Fail gracefully if offline during background sync; keep browsing safe.
  }
}

function schedulePolicySyncAlarm() {
  if (!chrome.alarms) return;
  try {
    chrome.alarms.create(POLICY_SYNC_ALARM, {
      periodInMinutes: POLICY_SYNC_PERIOD_MINUTES,
    });
  } catch {
    // Ignore if alarms API unavailable.
  }
}

if (chrome.alarms) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm && alarm.name === POLICY_SYNC_ALARM) {
      syncPolicyRules().catch(() => {});
    }
  });
}

chrome.runtime.onInstalled.addListener(() => {
  schedulePolicySyncAlarm();
  syncBadgeState();
  syncPolicyRules().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  schedulePolicySyncAlarm();
  syncBadgeState();
  syncPolicyRules().catch(() => {});
});

schedulePolicySyncAlarm();
syncBadgeState();
syncPolicyRules().catch(() => {});

async function evaluateUrl(targetUrl, settings) {
  const response = await fetch(`${settings.serverUrl}/api/check`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": settings.apiKey,
      "X-Client-ID": settings.extensionClientId,
    },
    body: JSON.stringify({
      url: targetUrl,
      user_id: settings.userId,
    }),
  });

  if (!response.ok) {
    await chrome.storage.local.set({
      lastError: `Server returned HTTP ${response.status}`,
    });
    return null;
  }

  const data = await response.json();
  await chrome.storage.local.remove(["lastError", "setupRequired"]);
  await setCachedVerdict(targetUrl, data);
  return data;
}

async function redirectTabToWarning(tabId, verdictData, targetUrl, { logged = true } = {}) {
  await chrome.storage.local.set({
    lastBlockedVerdict: {
      ...verdictData,
      original_clicked_url: targetUrl,
    },
  });

  const warningUrl = new URL(chrome.runtime.getURL("warning.html"));
  if (verdictData && verdictData.source) {
    warningUrl.searchParams.set("source", String(verdictData.source));
  }
  if (logged) {
    warningUrl.searchParams.set("logged", "1");
  }
  if (verdictData && verdictData.domain) {
    warningUrl.searchParams.set("domain", String(verdictData.domain));
  }
  if (targetUrl) {
    warningUrl.searchParams.set("url", targetUrl);
  }

  if (typeof tabId === "number") {
    lastTabOrigin.delete(tabId);
    lastTabBaseUrl.delete(tabId);
    await chrome.tabs.update(tabId, { url: warningUrl.toString() });
  } else {
    await chrome.tabs.create({ url: warningUrl.toString() });
  }
}

async function handleCheckUrl(message, sender) {
  const targetUrl = message.url;
  const navigateUrl = message.navigateUrl || targetUrl;
  const openInNewTab = Boolean(message.openInNewTab);

  if (await isTemporarilyBypassed(targetUrl)) {
    markRecentlyAllowed(targetUrl);
    markRecentlyAllowed(navigateUrl);
    if (openInNewTab) {
      await chrome.tabs.create({ url: navigateUrl });
    }
    return { action: "allow" };
  }

  const settings = await getSettings();
  if (!settings.isConfigured) {
    await syncBadgeState();
    if (openInNewTab) {
      await chrome.tabs.create({ url: navigateUrl });
    }
    return { action: "allow" };
  }

  const cached = await getCachedVerdict(targetUrl);
  if (cached) {
    if (cached.verdict === "phishing") {
      await redirectTabToWarning(
        sender && sender.tab ? sender.tab.id : undefined,
        cached,
        targetUrl,
        { logged: true }
      );
      return { action: "block", verdict: cached };
    }
    markRecentlyAllowed(targetUrl);
    markRecentlyAllowed(navigateUrl);
    if (openInNewTab) {
      await chrome.tabs.create({ url: navigateUrl });
    }
    return { action: "allow", verdict: cached };
  }

  try {
    const data = await evaluateUrl(targetUrl, settings);
    if (!data) {
      if (openInNewTab) {
        await chrome.tabs.create({ url: navigateUrl });
      }
      return { action: "allow" };
    }

    if (data.verdict === "phishing") {
      await redirectTabToWarning(
        sender && sender.tab ? sender.tab.id : undefined,
        data,
        targetUrl,
        { logged: true }
      );
      return { action: "block", verdict: data };
    }

    markRecentlyAllowed(targetUrl);
    markRecentlyAllowed(navigateUrl);
    if (openInNewTab) {
      await chrome.tabs.create({ url: navigateUrl });
    }
    return { action: "allow", verdict: data };
  } catch {
    if (openInNewTab) {
      await chrome.tabs.create({ url: navigateUrl });
    }
    return { action: "allow" };
  }
}

async function handleTabNavigation(tabId, rawUrl) {
  const parsed = parseWebUrl(rawUrl);
  if (!parsed) {
    lastTabOrigin.delete(tabId);
    lastTabBaseUrl.delete(tabId);
    return;
  }

  const prevOrigin = lastTabOrigin.get(tabId);
  const baseUrl = getBaseUrl(parsed);
  const prevBaseUrl = lastTabBaseUrl.get(tabId);

  lastTabOrigin.set(tabId, parsed.origin);
  lastTabBaseUrl.set(tabId, baseUrl);

  if (prevOrigin === parsed.origin || prevBaseUrl === baseUrl) {
    return;
  }

  const settings = await getSettings();
  if (!settings.isConfigured) {
    await syncBadgeState();
    return;
  }
  if (shouldSkipUrl(rawUrl, settings.serverUrl)) {
    return;
  }
  if (await isTemporarilyBypassed(rawUrl)) {
    return;
  }
  if (isRecentlyAllowed(rawUrl)) {
    return;
  }

  const cached = await getCachedVerdict(rawUrl);
  if (cached) {
    if (cached.verdict === "phishing") {
      await redirectTabToWarning(tabId, cached, rawUrl, { logged: true });
    } else {
      markRecentlyAllowed(rawUrl);
    }
    return;
  }

  if (inFlightTabChecks.get(tabId) === baseUrl) {
    return;
  }

  inFlightTabChecks.set(tabId, baseUrl);
  try {
    const data = await evaluateUrl(rawUrl, settings);
    if (!data) return;

    if (data.verdict === "phishing") {
      await redirectTabToWarning(tabId, data, rawUrl, { logged: true });
    } else {
      markRecentlyAllowed(rawUrl);
    }
  } catch {
    // Fail open when Sentinel is offline/unreachable so browsing continues uninterrupted.
  } finally {
    if (inFlightTabChecks.get(tabId) === baseUrl) {
      inFlightTabChecks.delete(tabId);
    }
  }
}

async function handleLogPolicyBlock(rawUrl) {
  const parsed = parseWebUrl(rawUrl);
  if (!parsed) return { ok: false };
  const baseUrl = getBaseUrl(parsed);

  const now = Date.now();
  const recentExpiry = recentPolicyLogs.get(baseUrl);
  if (recentExpiry && now < recentExpiry) {
    return { ok: true, deduplicated: true };
  }
  if (inFlightPolicyLogs.has(baseUrl)) {
    return { ok: true, deduplicated: true };
  }

  const settings = await getSettings();
  if (!settings.isConfigured) {
    return { ok: false };
  }

  inFlightPolicyLogs.add(baseUrl);
  try {
    const data = await evaluateUrl(rawUrl, settings);
    recentPolicyLogs.set(baseUrl, Date.now() + POLICY_LOG_DEDUP_MS);
    if (data) {
      await chrome.storage.local.set({
        lastBlockedVerdict: {
          ...data,
          original_clicked_url: rawUrl,
        },
      });
    }
    return { ok: Boolean(data), verdict: data };
  } catch {
    return { ok: false };
  } finally {
    inFlightPolicyLogs.delete(baseUrl);
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo || typeof changeInfo.url !== "string") {
    return;
  }
  handleTabNavigation(tabId, changeInfo.url).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  lastTabOrigin.delete(tabId);
  lastTabBaseUrl.delete(tabId);
  inFlightTabChecks.delete(tabId);
});

async function handleSubmitReport(payload) {
  const settings = await getSettings();
  if (!settings.isConfigured) {
    return {
      ok: false,
      error: "Sentinel is not set up yet. Open Extension options to connect.",
    };
  }

  try {
    const response = await fetch(`${settings.serverUrl}/api/reports`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": settings.apiKey,
        "X-Client-ID": settings.extensionClientId,
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      return {
        ok: false,
        error: "Could not send your report right now. Please try again or contact IT support.",
      };
    }

    const report = await response.json();
    return { ok: true, report };
  } catch {
    return {
      ok: false,
      error: "Sentinel protection is offline. Check your connection or contact IT support.",
    };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) {
    return false;
  }

  if (message.type === "CHECK_URL") {
    handleCheckUrl(message, sender)
      .then(sendResponse)
      .catch(() => sendResponse({ action: "allow" }));
    return true;
  }

  if (message.type === "LOG_POLICY_BLOCK") {
    handleLogPolicyBlock(message.url)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === "ALLOW_ONCE") {
    markTemporaryBypass(message.url);
    chrome.storage.local
      .set({
        temporaryAllow: {
          url: message.url,
          expiresAt: Date.now() + BYPASS_TTL_MS,
        },
      })
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === "SUBMIT_REPORT") {
    handleSubmitReport(message.payload)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, error: "Could not submit report." }));
    return true;
  }

  if (message.type === "SYNC_BADGE") {
    syncBadgeState()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === "SYNC_POLICY") {
    clearSessionVerdictCache()
      .then(() => syncPolicyRules())
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === "CLEAR_CACHES") {
    clearAllCachesAndRules()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === "CHECK_MODEL_VERSION") {
    ensureModelVersionFresh(message.modelVersion)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  return false;
});
