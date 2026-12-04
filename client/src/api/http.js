import { dedupeInFlightGet } from "../utils/queryCache";

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export function resolveApiBaseUrl() {
  const configured = (import.meta.env.VITE_API_URL || "").trim().replace(/\/+$/, "");
  if (configured) {
    return configured;
  }
  if (import.meta.env.DEV) {
    return "http://127.0.0.1:8000";
  }
  // In production Docker builds, route through same-origin Nginx (/api -> api:8000).
  return "";
}

export async function apiRequest(path, { serverUrl, apiKey, method = "GET", body, params } = {}) {
  const resolvedBase = serverUrl !== undefined ? serverUrl : resolveApiBaseUrl();
  const base = (resolvedBase || "").trim().replace(/\/+$/, "");
  const origin =
    typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8000";
  const url = base ? new URL(`${base}${path}`, origin) : new URL(path, origin);

  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    });
  }

  const headers = {};
  if (apiKey) {
    headers["X-API-Key"] = apiKey;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const resolvedMethod = String(method || "GET").toUpperCase();
  const executeRequest = async () => {
    const response = await fetch(url.toString(), {
      method: resolvedMethod,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    if (response.status === 204) {
      return null;
    }

    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const message =
        (payload && typeof payload.detail === "string" && payload.detail) ||
        `Request failed with HTTP ${response.status}.`;
      throw new ApiError(message, response.status);
    }

    return payload;
  };

  if (resolvedMethod === "GET") {
    const dedupeKey = `${url.pathname}${url.search}::${url.origin}::${apiKey || ""}`;
    return dedupeInFlightGet(dedupeKey, executeRequest);
  }

  return executeRequest();
}
