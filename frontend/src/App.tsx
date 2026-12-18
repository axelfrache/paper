import { localClear, localDelete, localGet, localSet } from "./lib/localStore";
import { loadWithCache } from "./lib/offline";
import { useEffect, useRef, useState } from "react";
import { onAccountDeleted } from "./lib/accountDeletion";
import { InvitePage } from "./components/InvitePage";
import { LoginPage } from "./components/LoginPage";
import { PasswordRequiredPage } from "./components/PasswordRequiredPage";
import { SetupPage } from "./components/SetupPage";
import {
  APIError,
  getAuthConfig,
  getCurrentUser,
  logout,
  registerUnauthorizedHandler,
} from "./lib/api";
import { NotesPage } from "./pages/NotesPage";
import type { AuthConfig, AuthUser } from "./types/auth";

export default function App() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const change = () => setOnline(navigator.onLine);
    window.addEventListener("online", change);
    window.addEventListener("offline", change);
    return () => {
      window.removeEventListener("online", change);
      window.removeEventListener("offline", change);
    };
  }, []);
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [accountDeleted, setAccountDeleted] = useState(false);
  const lastAccount = useRef<string | null>(null);
  if (user) lastAccount.current = user.id;
  const accountId = user?.id ?? lastAccount.current;
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [theme, setTheme] = useState<"light" | "dark">(() => initialTheme());

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("paper.theme", theme);
    } catch {}
  }, [theme]);

  useEffect(() => {
    const load = async () => {
      try {
        // Offline, fall back to the last session seen on this device.
        const authConfig = await loadWithCache(
          getAuthConfig,
          () => localGet<AuthConfig>("session:config"),
          (value) => localSet("session:config", value),
        );
        setConfig(authConfig.value);
        try {
          const current = await loadWithCache(
            getCurrentUser,
            () => localGet<AuthUser>("session:user"),
            (value) => localSet("session:user", value),
          );
          setUser(current.value);
        } catch (error) {
          if (!(error instanceof APIError) || error.status !== 401) {
            throw error;
          }
          void localDelete("session:user");
        }
      } catch (error) {
        setLoadError(true);
      } finally {
        setLoading(false);
      }
    };
    void load();
  }, []);

  useEffect(() => registerUnauthorizedHandler(() => setUser(null)), []);

  useEffect(() => {
    if (!accountId) return;
    return onAccountDeleted(accountId, () => {
      void localClear();
      setUser(null);
      setAccountDeleted(true);
    });
  }, [accountId]);

  if (loading) {
    return <div className="auth-loading" aria-label="Loading" />;
  }

  if (loadError || !config) {
    return (
      <div className="auth-unavailable">
        <img
          className="pwa-offline-icon"
          src="/paper-appicon.svg"
          alt="Paper"
        />
        <strong>{online ? "Paper is unavailable" : "You’re offline"}</strong>
        <p>
          {online
            ? "Check your connection and try again."
            : "Connect to the internet to open your notes. Offline note access is not available yet."}
        </p>
        <button type="button" onClick={() => window.location.reload()}>
          Try again
        </button>
      </div>
    );
  }

  if (accountDeleted) {
    return (
      <div className="auth-unavailable" role="status">
        <strong>Your Paper data has been deleted.</strong>
        <p>
          {config.provider === "oidc"
            ? "Your SSO account and access to other applications are unchanged. Signing in again opens an empty Paper workspace."
            : config.provider === "dev"
              ? "Your configured identity remains available with an empty workspace."
              : "Your local account and its data have been removed."}
        </p>
        <button type="button" onClick={() => setAccountDeleted(false)}>
          Back to sign in
        </button>
      </div>
    );
  }

  const inviteToken = /^\/invite\/([^/]+)\/?$/.exec(
    window.location.pathname,
  )?.[1];
  if (inviteToken && config.provider === "local") {
    return <InvitePage token={decodeURIComponent(inviteToken)} theme={theme} />;
  }

  if (!user && config.setupRequired) {
    return (
      <SetupPage
        theme={theme}
        onToggleTheme={() =>
          setTheme((current) => (current === "dark" ? "light" : "dark"))
        }
      />
    );
  }

  if (!user) {
    return (
      <LoginPage
        config={config}
        theme={theme}
        error={new URLSearchParams(window.location.search).has("authError")}
        errorMessage={
          new URLSearchParams(window.location.search).get("authMessage") ??
          undefined
        }
        onToggleTheme={() =>
          setTheme((current) => (current === "dark" ? "light" : "dark"))
        }
      />
    );
  }

  if (user.mustChangePassword) {
    return (
      <PasswordRequiredPage
        user={user}
        theme={theme}
        onLogout={async () => {
          const result = await logout();
          await localClear();
          window.location.assign(result.redirectTo || "/");
        }}
      />
    );
  }

  return (
    <NotesPage
      key={user.id}
      user={user}
      authProvider={config.provider}
      aiEnabled={config.aiEnabled}
      onLogout={
        config.proxySignIn
          ? undefined
          : async () => {
              const result = await logout();
              await localClear();
              window.location.assign(result.redirectTo || "/");
            }
      }
    />
  );
}

function initialTheme(): "light" | "dark" {
  try {
    const saved = localStorage.getItem("paper.theme");
    if (saved === "light" || saved === "dark") {
      return saved;
    }
  } catch {
    return "light";
  }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}
