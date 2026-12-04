import { createContext, useContext, useState } from "react";
import { ApiError, apiRequest, resolveApiBaseUrl } from "../api/http";
import { invalidateCache } from "../utils/queryCache";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  // Admin API key lives strictly in React memory — never persisted or baked into Vite env.
  const [apiKey, setApiKey] = useState("");
  const serverUrl = resolveApiBaseUrl();

  const signIn = async ({ apiKey: candidateKey }) => {
    const cleanKey = (candidateKey || "").trim();
    if (!cleanKey) {
      throw new Error("Administrator access key is required.");
    }

    try {
      // Verify Admin API key against a protected admin route before entering the console.
      await apiRequest("/api/models", {
        serverUrl,
        apiKey: cleanKey,
      });
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        throw new Error("Invalid access key — please check your key and try again.");
      }
      if (err instanceof TypeError) {
        throw new Error("Unable to reach the authentication server — please try again.");
      }
      throw new Error(
        err instanceof Error && err.message
          ? err.message.endsWith(".")
            ? err.message
            : `${err.message}.`
          : "Authentication failed — please try again."
      );
    }

    setApiKey(cleanKey);
  };

  const signOut = () => {
    invalidateCache();
    setApiKey("");
  };

  return (
    <AuthContext.Provider
      value={{
        apiKey,
        serverUrl,
        isAuthenticated: Boolean(apiKey),
        signIn,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
