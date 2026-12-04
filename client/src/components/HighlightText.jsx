function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function sliceMatchedSnippet(text, query, { leadingChars = 24, maxLength = 82 } = {}) {
  const source = String(text || "");
  const trimmed = String(query || "").trim();
  if (!trimmed || source.length <= maxLength) {
    return source;
  }

  const matchIdx = source.toLowerCase().indexOf(trimmed.toLowerCase());
  if (matchIdx === -1 || matchIdx + trimmed.length <= maxLength - 4) {
    return source;
  }

  const start = Math.max(0, matchIdx - leadingChars);
  const end = Math.min(source.length, start + maxLength);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < source.length ? "…" : "";
  return `${prefix}${source.slice(start, end)}${suffix}`;
}

export function HighlightText({ text, query }) {
  if (text === null || text === undefined || text === "") {
    return "";
  }

  const source = String(text);
  const trimmed = String(query || "").trim();
  if (!trimmed) {
    return source;
  }

  const regex = new RegExp(`(${escapeRegExp(trimmed)})`, "gi");
  const parts = source.split(regex);
  const needle = trimmed.toLowerCase();

  return (
    <>
      {parts.map((part, idx) =>
        part.toLowerCase() === needle ? (
          <mark
            key={idx}
            className="rounded-[2px] bg-amber-200/75 px-0 text-inherit dark:bg-amber-400/25"
          >
            {part}
          </mark>
        ) : (
          part
        )
      )}
    </>
  );
}
