import { KeyRound, Pencil, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  APIError,
  checkAuthProvider,
  createAuthProvider,
  deleteAuthProvider,
  listAuthProviders,
  updateAuthProvider,
} from "../lib/api";
import type { AuthProviderInput, AuthProviderView } from "../types/auth";

type Draft = {
  id: string | null;
  name: string;
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  hasSecret: boolean;
  scopes: string;
  roleClaim: string;
  adminRole: string;
  allowedDomains: string;
  autoCreate: boolean;
  enabled: boolean;
};

const emptyDraft: Draft = {
  id: null,
  name: "",
  issuerUrl: "",
  clientId: "",
  clientSecret: "",
  hasSecret: false,
  scopes: "",
  roleClaim: "",
  adminRole: "",
  allowedDomains: "",
  autoCreate: true,
  enabled: true,
};

const draftOf = (provider: AuthProviderView): Draft => ({
  id: provider.id,
  name: provider.name,
  issuerUrl: provider.issuerUrl,
  clientId: provider.clientId,
  clientSecret: "",
  hasSecret: provider.hasSecret,
  scopes: provider.scopes.join(" "),
  roleClaim: provider.roleClaim,
  adminRole: provider.adminRole,
  allowedDomains: provider.allowedDomains.join(", "),
  autoCreate: provider.autoCreate,
  enabled: provider.enabled,
});

const inputOf = (draft: Draft): AuthProviderInput => ({
  name: draft.name,
  issuerUrl: draft.issuerUrl,
  clientId: draft.clientId,
  clientSecret: draft.clientSecret,
  scopes: draft.scopes.split(/[\s,]+/).filter(Boolean),
  roleClaim: draft.roleClaim,
  adminRole: draft.adminRole,
  allowedDomains: draft.allowedDomains.split(/[\s,]+/).filter(Boolean),
  autoCreate: draft.autoCreate,
  enabled: draft.enabled,
});

/** OIDC sign-in providers (Keycloak, Authentik, Google…) for an instance with local accounts. */
export function AdminProviders({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [providers, setProviders] = useState<AuthProviderView[]>([]);
  const [redirectUrl, setRedirectUrl] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [checkResult, setCheckResult] = useState("");

  const refresh = useCallback(async () => {
    const result = await listAuthProviders();
    setProviders(result.providers);
    setRedirectUrl(result.redirectUrl);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    refresh()
      .catch((caught) => setError(message(caught, "Could not load providers.")))
      .finally(() => setLoaded(true));
  }, [refresh]);

  const run = async (action: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError("");
    try {
      await action();
      await refresh();
      after?.();
    } catch (caught) {
      setError(message(caught, "Something went wrong."));
    } finally {
      setBusy(false);
    }
  };

  const edit = (next: Draft | null) => {
    setDraft(next);
    setCheckResult("");
    setError("");
  };

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft) return;
    void run(
      () =>
        draft.id
          ? updateAuthProvider(draft.id, inputOf(draft))
          : createAuthProvider(inputOf(draft)),
      () => edit(null),
    );
  };

  const test = async () => {
    if (!draft) return;
    setBusy(true);
    setError("");
    setCheckResult("");
    try {
      const result = await checkAuthProvider(draft.issuerUrl);
      setCheckResult(`Found it: ${result.authorizationEndpoint}`);
    } catch (caught) {
      setError(message(caught, "Could not reach the provider."));
    } finally {
      setBusy(false);
    }
  };

  const field = (key: keyof Draft, value: string | boolean) =>
    setDraft((current) => (current ? { ...current, [key]: value } : current));

  return (
    <dialog
      className="admin-dialog"
      ref={dialogRef}
      aria-label="Sign-in providers"
      onClose={onClose}
    >
      <header>
        <div className="account-dialog-icon">
          <KeyRound size={17} strokeWidth={1.8} />
        </div>
        <strong>Sign-in providers</strong>
        <button
          type="button"
          onClick={() => dialogRef.current?.close()}
          aria-label="Close"
        >
          <X size={15} />
        </button>
      </header>
      {error ? (
        <div className="admin-error" role="alert">
          {error}
        </div>
      ) : null}
      {draft ? (
        <form className="admin-form" onSubmit={save}>
          {redirectUrl ? (
            <p className="admin-hint">
              Register this redirect URI at your provider:{" "}
              <code>{redirectUrl}</code>
            </p>
          ) : null}
          <label>
            <span>Name</span>
            <input
              required
              value={draft.name}
              placeholder="Company SSO"
              onChange={(event) => field("name", event.target.value)}
            />
          </label>
          <label>
            <span>Issuer URL</span>
            <input
              required
              value={draft.issuerUrl}
              placeholder="https://auth.example.com/realms/paper"
              onChange={(event) => field("issuerUrl", event.target.value)}
            />
          </label>
          <div className="admin-form-row">
            <button type="button" disabled={busy} onClick={() => void test()}>
              Test connection
            </button>
            {checkResult ? <small>{checkResult}</small> : null}
          </div>
          <label>
            <span>Client ID</span>
            <input
              required
              value={draft.clientId}
              onChange={(event) => field("clientId", event.target.value)}
            />
          </label>
          <label>
            <span>Client secret</span>
            <input
              type="password"
              autoComplete="new-password"
              value={draft.clientSecret}
              placeholder={
                draft.hasSecret ? "Unchanged. Type to replace it." : ""
              }
              onChange={(event) => field("clientSecret", event.target.value)}
            />
          </label>
          <label>
            <span>Scopes</span>
            <input
              value={draft.scopes}
              placeholder="openid profile email (default)"
              onChange={(event) => field("scopes", event.target.value)}
            />
          </label>
          <div className="admin-form-row">
            <label>
              <span>Role claim</span>
              <input
                value={draft.roleClaim}
                placeholder="realm_access.roles"
                onChange={(event) => field("roleClaim", event.target.value)}
              />
            </label>
            <label>
              <span>Admin role</span>
              <input
                value={draft.adminRole}
                placeholder="paper-admin"
                onChange={(event) => field("adminRole", event.target.value)}
              />
            </label>
          </div>
          <label>
            <span>Allowed email domains</span>
            <input
              value={draft.allowedDomains}
              placeholder="Everyone, or example.com, corp.example"
              onChange={(event) => field("allowedDomains", event.target.value)}
            />
          </label>
          <label className="admin-check">
            <input
              type="checkbox"
              checked={draft.autoCreate}
              onChange={(event) => field("autoCreate", event.target.checked)}
            />
            <span>Create an account the first time someone signs in</span>
          </label>
          <label className="admin-check">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(event) => field("enabled", event.target.checked)}
            />
            <span>Show this provider on the sign-in screen</span>
          </label>
          <div className="admin-form-row">
            <button type="submit" disabled={busy}>
              {draft.id ? "Save changes" : "Add provider"}
            </button>
            <button type="button" disabled={busy} onClick={() => edit(null)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          <ul className="admin-users">
            {!loaded ? <li className="admin-empty">Loading…</li> : null}
            {loaded && providers.length === 0 ? (
              <li className="admin-empty">
                No provider yet. Add Keycloak, Authentik or any OpenID Connect
                provider.
              </li>
            ) : null}
            {providers.map((provider) => (
              <li
                key={provider.id}
                data-disabled={!provider.enabled || undefined}
              >
                <div className="admin-user-row">
                  <div className="admin-user-name">
                    <strong>{provider.name}</strong>
                    <small>{provider.issuerUrl}</small>
                  </div>
                  <div className="admin-user-badges">
                    {!provider.enabled ? <span>Hidden</span> : null}
                  </div>
                </div>
                <div className="admin-user-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => edit(draftOf(provider))}
                  >
                    <Pencil size={12} /> Edit
                  </button>
                  <button
                    type="button"
                    className="danger"
                    disabled={busy}
                    onClick={() =>
                      setConfirmDelete(
                        confirmDelete === provider.id ? null : provider.id,
                      )
                    }
                  >
                    <Trash2 size={12} /> Delete
                  </button>
                </div>
                {confirmDelete === provider.id ? (
                  <div className="admin-user-panel">
                    <small>
                      People who only sign in with {provider.name} will not be
                      able to sign in until you reset their password.
                    </small>
                    <button
                      type="button"
                      className="danger"
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () => deleteAuthProvider(provider.id),
                          () => setConfirmDelete(null),
                        )
                      }
                    >
                      Delete provider
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
          <div className="admin-footer">
            <button type="button" onClick={() => edit({ ...emptyDraft })}>
              Add a provider
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}

function message(caught: unknown, fallback: string) {
  return caught instanceof APIError ? caught.message : fallback;
}
