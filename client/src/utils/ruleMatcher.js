export function normalizeDomainValue(rawValue) {
  return String(rawValue || "")
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .split(/[/?#]/)[0]
    .replace(/^\*\./, "")
    .replace(/\.+$/, "");
}

export function normalizeUrlValue(rawValue) {
  return String(rawValue || "")
    .trim()
    .toLowerCase()
    .replace(/\/+$/, "");
}

function doesRuleMatchTarget(rule, targetDomain, targetUrl) {
  if (!rule) return false;
  const scope = String(rule.match_type ?? rule.scope ?? "")
    .trim()
    .toLowerCase();
  const rawValue = rule.pattern ?? rule.value;

  if (scope === "domain") {
    const ruleDomain = normalizeDomainValue(rawValue);
    if (!ruleDomain || !targetDomain) return false;
    return targetDomain === ruleDomain || targetDomain.endsWith(`.${ruleDomain}`);
  }

  if (scope === "url") {
    const ruleUrl = normalizeUrlValue(rawValue);
    if (!ruleUrl || !targetUrl) return false;
    return targetUrl === ruleUrl;
  }

  return false;
}

export function getActiveRuleForTarget(url, domain, activeRules = []) {
  const targetDomain = normalizeDomainValue(domain || url);
  const targetUrl = normalizeUrlValue(url);
  if (!targetDomain && !targetUrl) return null;

  const matches = (activeRules || []).filter((rule) =>
    doesRuleMatchTarget(rule, targetDomain, targetUrl)
  );
  if (matches.length === 0) return null;

  matches.sort((a, b) => {
    const aTypeRank = a.list_type === "allow" ? 0 : 1;
    const bTypeRank = b.list_type === "allow" ? 0 : 1;
    if (aTypeRank !== bTypeRank) return aTypeRank - bTypeRank;

    const aScope = String(a.match_type ?? a.scope ?? "").trim().toLowerCase();
    const bScope = String(b.match_type ?? b.scope ?? "").trim().toLowerCase();
    if (aScope !== bScope) return aScope === "url" ? -1 : 1;

    const aLen = String(a.pattern ?? a.value ?? "").trim().length;
    const bLen = String(b.pattern ?? b.value ?? "").trim().length;
    return bLen - aLen;
  });

  return matches[0];
}

export function getActiveRuleForVerdict(verdict, activeRules = []) {
  if (!verdict) return null;
  return getActiveRuleForTarget(verdict.normalized_url, verdict.domain, activeRules);
}

export function isRuleStillActive(verdict, activeRules = []) {
  if (!verdict || (verdict.source !== "allow_list" && verdict.source !== "block_list")) {
    return false;
  }

  const expectedListType = verdict.source === "allow_list" ? "allow" : "block";
  const targetDomain = normalizeDomainValue(verdict.domain || verdict.normalized_url);
  const targetUrl = normalizeUrlValue(verdict.normalized_url);

  return (activeRules || []).some(
    (rule) =>
      rule &&
      rule.list_type === expectedListType &&
      doesRuleMatchTarget(rule, targetDomain, targetUrl)
  );
}
