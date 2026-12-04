import { apiRequest } from "./http";

export function fetchVerdicts(
  auth,
  { limit = 50, offset = 0, all = false, verdict, source, search } = {}
) {
  return apiRequest("/api/verdicts", {
    ...auth,
    params: all
      ? { all: true, verdict, source, search }
      : { limit, offset, verdict, source, search },
  });
}

export function fetchVerdictStats(auth) {
  return apiRequest("/api/verdicts/stats", auth);
}
