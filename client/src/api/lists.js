import { ApiError, apiRequest } from "./http";

export function fetchLists(auth, { listType } = {}) {
  return apiRequest("/api/lists", {
    ...auth,
    params: { list_type: listType },
  });
}

export function createListEntry(auth, payload) {
  return apiRequest("/api/lists", {
    ...auth,
    method: "POST",
    body: payload,
  });
}

export function deleteListEntry(auth, listId) {
  return apiRequest(`/api/lists/${listId}`, {
    ...auth,
    method: "DELETE",
  });
}

/**
 * Add a domain override rule or move an existing conflicting domain rule across Allow/Block lists.
 */
export async function upsertDomainRule(
  auth,
  { domain, listType, note = "", createdBy = "admin" }
) {
  const cleanDomain = domain.trim().toLowerCase();
  const payload = {
    list_type: listType,
    match_type: "domain",
    pattern: cleanDomain,
    note: note.trim(),
    created_by: createdBy,
  };

  try {
    const entry = await createListEntry(auth, payload);
    if (entry?.already_covered) {
      return { status: "exists", entry };
    }
    if (entry?.replaced_rule_type) {
      return { status: "moved", previousListType: entry.replaced_rule_type, entry };
    }
    return { status: "added", entry };
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      const allRules = await fetchLists(auth);
      const existing = (allRules || []).find(
        (rule) =>
          rule.match_type === "domain" &&
          String(rule.pattern || "").trim().toLowerCase() === cleanDomain
      );
      if (existing && existing.list_type !== listType) {
        await deleteListEntry(auth, existing.id);
        const entry = await createListEntry(auth, payload);
        return { status: "moved", previousListType: existing.list_type, entry };
      }
      if (existing && existing.list_type === listType) {
        return { status: "exists", entry: existing };
      }
    }
    throw err;
  }
}
