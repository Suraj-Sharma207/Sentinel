import { apiRequest } from "./http";

export function fetchModels(auth) {
  return apiRequest("/api/models", auth);
}

export function activateModel(auth, modelId) {
  return apiRequest(`/api/models/${modelId}/activate`, {
    ...auth,
    method: "POST",
  });
}

export function triggerRetrain(auth) {
  return apiRequest("/api/models/retrain", {
    ...auth,
    method: "POST",
  });
}

export function fetchRetrainStatus(auth) {
  return apiRequest("/api/models/retrain/status", auth);
}

export function fetchHealth(serverUrl) {
  return apiRequest("/health", { serverUrl });
}
