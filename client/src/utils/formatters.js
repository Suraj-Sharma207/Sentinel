export function formatTimestamp(isoString, { includeSeconds = false } = {}) {
  if (!isoString) return "—";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return String(isoString);
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    ...(includeSeconds ? { second: "2-digit", hour12: false } : {}),
  }).format(date);
}

export function formatPercent(value, digits = 1) {
  if (typeof value !== "number" || Number.isNaN(value)) return "—";
  return `${(value * 100).toFixed(digits)}%`;
}

export const SOURCE_BADGE_TONE = {
  allow_list: "allow",
  block_list: "block",
  ml_model: "info",
  cache: "neutral",
};

export function formatSourceLabel(source) {
  const map = {
    allow_list: "Allow List",
    block_list: "Block List",
    cache: "Cache",
    ml_model: "ML Model",
  };
  return map[source] || source || "—";
}

export function parseVerdictReasons(rawReasons, source) {
  const isOverride = source === "allow_list" || source === "block_list";
  const fallback = isOverride
    ? ["Matched organization allow/block list rule."]
    : ["No detection factors recorded."];
  const list = Array.isArray(rawReasons) && rawReasons.length > 0 ? rawReasons : fallback;

  const bullets = [];
  const adminNotes = [];

  for (const item of list) {
    let text = String(item || "").trim().replace(/\bsign into\b/gi, "sign in to");
    if (!text) continue;

    const noteMatch = text.match(/\s*Admin note:\s*(.+?)\.?$/i);
    if (noteMatch) {
      const cleanedNote = noteMatch[1].trim().replace(/\.$/, "");
      if (cleanedNote) {
        adminNotes.push(cleanedNote);
      }
      text = text.slice(0, noteMatch.index).trim();
    }

    if (text) {
      bullets.push(text.endsWith(".") ? text : `${text}.`);
    }
  }

  return {
    bullets: bullets.length > 0 ? bullets : fallback,
    adminNotes,
  };
}

export function splitDisplayUrl(rawUrl) {
  const value = String(rawUrl || "");
  const match = value.match(/^([a-z][a-z0-9+.-]*:\/\/)([^/?#]+)(.*)$/i);
  if (!match) {
    return { prefix: "", domain: value, suffix: "" };
  }
  return {
    prefix: match[1],
    domain: match[2],
    suffix: match[3],
  };
}
