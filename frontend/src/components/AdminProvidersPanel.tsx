import {
  Check,
  ChevronLeft,
  Copy,
  Globe,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import {
  checkAuthProvider,
  createAuthProvider,
  deleteAuthProvider,
  setRegistrationEnabled,
  updateAuthProvider,
} from "../lib/api";
import { copyText } from "../lib/copyText";
import type {
  AdminSettings,
  AuthProviderInput,
  AuthProviderView,
} from "../types/auth";
import { adminMessage } from "./adminShared";
import type { AdminRunner } from "./adminShared";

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
  domains: string[];
  domainDraft: string;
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
  domains: [],
  domainDraft: "",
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
  domains: provider.allowedDomains,
  domainDraft: "",
  autoCreate: provider.autoCreate,
  enabled: provider.enabled,
});

const splitList = (text: string) => text.split(/[\s,]+/).filter(Boolean);

const inputOf = (draft: Draft): AuthProviderInput => ({
  name: draft.name,
  issuerUrl: draft.issuerUrl,
  clientId: draft.clientId,
  clientSecret: draft.clientSecret,
  scopes: splitList(draft.scopes),
  roleClaim: draft.roleClaim,
  adminRole: draft.adminRole,
  allowedDomains: [...draft.domains, ...splitList(draft.domainDraft)],
  autoCreate: draft.autoCreate,
  enabled: draft.enabled,
});

type AdminProvidersPanelProps = {
  providers: AuthProviderView[];
  settings: AdminSettings | null;
  redirectUrl: string;
  loaded: boolean;
  busy: boolean;
  run: AdminRunner;
  setError: (message: string) => void;
};

function Switch({
  on,
  label,
  disabled,
  onToggle,
}: {
  on: boolean;
  label: string;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={on ? "ac-switch on" : "ac-switch"}
      disabled={disabled}
      onClick={onToggle}
    />
  );
}

export function AdminProvidersPanel({
  providers,
  settings,
  redirectUrl,
  loaded,
  busy,
  run,
  setError,
}: AdminProvidersPanelProps) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [checkResult, setCheckResult] = useState("");
  const [copied, setCopied] = useState(false);

  const edit = (next: Draft | null) => {
    setDraft(next);
    setConfirmDelete(false);
    setCheckResult("");
    setError("");
  };

  const patch = (change: Partial<Draft>) =>
    setDraft((current) => (current ? { ...current, ...change } : current));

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
    setError("");
    setCheckResult("");
    try {
      const result = await checkAuthProvider(draft.issuerUrl);
      setCheckResult(result.authorizationEndpoint);
    } catch (caught) {
      setError(adminMessage(caught, "Could not reach the provider."));
    }
  };

  const copyRedirect = async () => {
    if (await copyText(redirectUrl)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  };

  const addDomain = () => {
    if (!draft) return;
    const added = splitList(draft.domainDraft).filter(
      (domain) => !draft.domains.includes(domain),
    );
    patch({ domains: [...draft.domains, ...added], domainDraft: "" });
  };

  const domainKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      addDomain();
    }
  };

  const redirectStrip = redirectUrl ? (
    <div className="ac-uri">
      <div className="ac-grow">
        <small>Register this redirect URI at your provider</small>
        <code>{redirectUrl}</code>
      </div>
      <button
        type="button"
        className="ac-btn sm"
        onClick={() => void copyRedirect()}
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  ) : null;

  if (draft) {
    return (
      <form className="ac-form" onSubmit={save}>
        <div className="ac-crumb">
          <button type="button" onClick={() => edit(null)}>
            <ChevronLeft size={13} /> Sign-in
          </button>
          <span>/</span>
          <span>{draft.id ? draft.name || "Provider" : "New provider"}</span>
        </div>
        <header className="ac-head tight">
          <div className="ac-grow">
            <h2>
              {draft.id ? `Edit ${draft.name || "provider"}` : "Add a provider"}
            </h2>
          </div>
        </header>
        <div className="ac-form-body">
          {redirectStrip}
          <div className="ac-cols">
            <div className="ac-col">
              <div className="ac-st">Connection</div>
              <label className="ac-field">
                <span>Name</span>
                <input
                  required
                  value={draft.name}
                  placeholder="Company SSO"
                  onChange={(event) => patch({ name: event.target.value })}
                />
              </label>
              <label className="ac-field">
                <span>Issuer URL</span>
                <input
                  required
                  value={draft.issuerUrl}
                  placeholder="https://auth.example.com/realms/paper"
                  onChange={(event) => patch({ issuerUrl: event.target.value })}
                />
                {checkResult ? (
                  <em className="ac-found">
                    <Check size={13} /> Provider found
                    <span>{checkResult}</span>
                  </em>
                ) : null}
              </label>
              <div>
                <button
                  type="button"
                  className="ac-btn sm"
                  disabled={busy || !draft.issuerUrl.trim()}
                  onClick={() => void test()}
                >
                  <RefreshCw size={14} /> Test connection
                </button>
              </div>
              <div className="ac-two">
                <label className="ac-field">
                  <span>Client ID</span>
                  <input
                    required
                    value={draft.clientId}
                    onChange={(event) =>
                      patch({ clientId: event.target.value })
                    }
                  />
                </label>
                <label className="ac-field">
                  <span>Client secret</span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={draft.clientSecret}
                    placeholder={draft.hasSecret ? "Unchanged" : ""}
                    onChange={(event) =>
                      patch({ clientSecret: event.target.value })
                    }
                  />
                </label>
              </div>
              <small className="ac-hint">
                The secret is encrypted on the server. Leave it empty to keep
                the current one.
              </small>
            </div>
            <div className="ac-col">
              <div className="ac-st">Who can sign in</div>
              <div className="ac-card compact">
                <div className="ac-grow">
                  <b>Create accounts automatically</b>
                  <span>The first time someone signs in</span>
                </div>
                <Switch
                  on={draft.autoCreate}
                  label="Create accounts automatically"
                  onToggle={() => patch({ autoCreate: !draft.autoCreate })}
                />
              </div>
              <div className="ac-card compact">
                <div className="ac-grow">
                  <b>Show on the sign-in screen</b>
                  <span>Adds a “Continue with {draft.name || "…"}” button</span>
                </div>
                <Switch
                  on={draft.enabled}
                  label="Show on the sign-in screen"
                  onToggle={() => patch({ enabled: !draft.enabled })}
                />
              </div>
              <div className="ac-field">
                <label htmlFor="ac-domain">
                  Allowed email domains <i>(optional)</i>
                </label>
                <div className="ac-input">
                  {draft.domains.map((domain) => (
                    <span className="ac-tag" key={domain}>
                      {domain}
                      <button
                        type="button"
                        aria-label={`Remove ${domain}`}
                        onClick={() =>
                          patch({
                            domains: draft.domains.filter(
                              (item) => item !== domain,
                            ),
                          })
                        }
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                  <input
                    id="ac-domain"
                    value={draft.domainDraft}
                    placeholder="Add a domain"
                    onChange={(event) =>
                      patch({ domainDraft: event.target.value })
                    }
                    onKeyDown={domainKey}
                    onBlur={addDomain}
                  />
                </div>
                <small>Empty means everyone the provider lets in.</small>
              </div>
              <div className="ac-st">Administrators</div>
              <div className="ac-two">
                <label className="ac-field">
                  <span>Role claim</span>
                  <input
                    className="mono"
                    value={draft.roleClaim}
                    placeholder="realm_access.roles"
                    onChange={(event) =>
                      patch({ roleClaim: event.target.value })
                    }
                  />
                </label>
                <label className="ac-field">
                  <span>Admin role</span>
                  <input
                    className="mono"
                    value={draft.adminRole}
                    placeholder="paper-admin"
                    onChange={(event) =>
                      patch({ adminRole: event.target.value })
                    }
                  />
                </label>
              </div>
              <small className="ac-hint">
                Anyone whose token has the admin role in that claim becomes an
                administrator.
              </small>
            </div>
          </div>
        </div>
        <footer className="ac-bar">
          {draft.id ? (
            confirmDelete ? (
              <>
                <span className="ac-bar-text">
                  People who only sign in with {draft.name} will need a new
                  password from you.
                </span>
                <button
                  type="button"
                  className="ac-btn sm danger"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => deleteAuthProvider(draft.id as string),
                      () => edit(null),
                    )
                  }
                >
                  Delete provider
                </button>
              </>
            ) : (
              <button
                type="button"
                className="ac-del"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={14} /> Delete provider
              </button>
            )
          ) : null}
          <span className="ac-grow" />
          <button type="button" className="ac-btn" onClick={() => edit(null)}>
            Cancel
          </button>
          <button type="submit" className="ac-btn pri" disabled={busy}>
            {draft.id ? "Save changes" : "Add provider"}
          </button>
        </footer>
      </form>
    );
  }

  return (
    <>
      <header className="ac-head">
        <div className="ac-grow">
          <h2>Sign-in</h2>
          <p>How people get into this Paper.</p>
        </div>
      </header>
      <div className="ac-body">
        <section>
          <div className="ac-sec-t">
            <h3>Registration</h3>
          </div>
          <div className="ac-card">
            <div className="ac-grow">
              <b>Let people create their own account</b>
              <span>
                When off, only administrators can add accounts from the Users
                page.
              </span>
            </div>
            <Switch
              on={settings?.registrationEnabled ?? false}
              label="Let people create their own account"
              disabled={busy || !settings || settings.registrationLocked}
              onToggle={() =>
                void run(() =>
                  setRegistrationEnabled(!settings?.registrationEnabled),
                )
              }
            />
          </div>
          {settings?.registrationLocked ? (
            <p className="ac-lock">
              <Lock size={12} /> Set by AUTH_REGISTRATION_ENABLED on the server:
              change it there.
            </p>
          ) : null}
        </section>
        <section>
          <div className="ac-sec-t">
            <h3>Sign-in providers</h3>
            <span>OpenID Connect</span>
            <span className="ac-grow" />
            <button
              type="button"
              className="ac-btn sm"
              disabled={busy}
              onClick={() => edit({ ...emptyDraft })}
            >
              <Plus size={14} /> Add provider
            </button>
          </div>
          {redirectStrip}
          {!loaded ? <p className="ac-empty">Loading…</p> : null}
          {loaded && providers.length === 0 ? (
            <p className="ac-empty">
              No provider yet. Add Keycloak, Authentik or any OpenID Connect
              provider.
            </p>
          ) : null}
          {providers.map((provider) => (
            <div
              key={provider.id}
              className={provider.enabled ? "ac-pcard" : "ac-pcard dim"}
            >
              <span className="ac-pico" aria-hidden="true">
                {/google/i.test(provider.issuerUrl) ? (
                  <Globe size={16} strokeWidth={1.8} />
                ) : (
                  <KeyRound size={16} strokeWidth={1.8} />
                )}
              </span>
              <div className="ac-grow">
                <div className="ac-pn">
                  {provider.name}
                  <span className="ac-state">
                    <span
                      className={provider.enabled ? "ac-dot" : "ac-dot off"}
                    />
                    {provider.enabled ? "On the sign-in screen" : "Hidden"}
                  </span>
                </div>
                <div className="ac-pu">{provider.issuerUrl}</div>
                <div className="ac-chips">
                  <span className="ac-chip">
                    {provider.autoCreate
                      ? "Creates accounts"
                      : "Existing accounts only"}
                  </span>
                  {provider.adminRole ? (
                    <span className="ac-chip">
                      Admin role: {provider.adminRole}
                    </span>
                  ) : null}
                  <span className="ac-chip">
                    {provider.allowedDomains.length > 0
                      ? provider.allowedDomains.join(", ")
                      : "Any email domain"}
                  </span>
                </div>
              </div>
              <div className="ac-pact">
                <button
                  type="button"
                  className="ac-btn sm"
                  disabled={busy}
                  onClick={() => edit(draftOf(provider))}
                >
                  <Pencil size={13} /> Edit
                </button>
                <Switch
                  on={provider.enabled}
                  label={`Show ${provider.name} on the sign-in screen`}
                  disabled={busy}
                  onToggle={() =>
                    void run(() =>
                      updateAuthProvider(provider.id, {
                        ...inputOf(draftOf(provider)),
                        enabled: !provider.enabled,
                      }),
                    )
                  }
                />
              </div>
            </div>
          ))}
          <p className="ac-info">
            <Lock size={15} /> Email and password sign-in is always available,
            so administrators can still get in if a provider is down.
          </p>
        </section>
      </div>
    </>
  );
}
