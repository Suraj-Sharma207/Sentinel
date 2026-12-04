import { apiRequest } from "./http";

export function fetchReports(auth, { status, q } = {}) {
  return apiRequest("/api/reports", {
    ...auth,
    params: { status, q },
  });
}

export function resolveReport(auth, reportId, payload) {
  return apiRequest(`/api/reports/${reportId}`, {
    ...auth,
    method: "PATCH",
    body: payload,
  });
}
