import { History, KeyRound, UsersRound, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  getAdminSettings,
  listAuthProviders,
  listManagedUsers,
} from "../lib/api";
import { useBackLayer } from "../lib/useBackLayer";
import type {
  AdminSettings,
  AuthProviderView,
  AuthUser,
  ManagedUser,
} from "../types/auth";
import { AdminActivityPanel } from "./AdminActivityPanel";
import { AdminProvidersPanel } from "./AdminProvidersPanel";
import { AdminUsersPanel } from "./AdminUsersPanel";
import { adminMessage } from "./adminShared";
import type { AdminRunner } from "./adminShared";

export type AdminSection = "users" | "providers" | "activity";

type AdminConsoleProps = {
  account: AuthUser;
  initial?: AdminSection;
  onClose: () => void;
};

/** Administration of an instance with local accounts: users, then sign-in options. */
export function AdminConsole({
  account,
  initial = "users",
  onClose,
}: AdminConsoleProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [section, setSection] = useState<AdminSection>(initial);
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [providers, setProviders] = useState<AuthProviderView[]>([]);
  const [redirectUrl, setRedirectUrl] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useBackLayer(true, () => {
    if (busy) return false;
    dialogRef.current?.close();
  });

  const reload = useCallback(async () => {
    const [nextUsers, nextSettings, nextProviders] = await Promise.all([
      listManagedUsers(),
      getAdminSettings(),
      listAuthProviders(),
    ]);
    setUsers(nextUsers);
    setSettings(nextSettings);
    setProviders(nextProviders.providers);
    setRedirectUrl(nextProviders.redirectUrl);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    reload()
      .catch((caught) =>
        setError(
          adminMessage(caught, "Could not load the administration data."),
        ),
      )
      .finally(() => setLoaded(true));
  }, [reload]);

  const run: AdminRunner = async (action, after) => {
    setBusy(true);
    setError("");
    try {
      await action();
      await reload();
      after?.();
    } catch (caught) {
      setError(adminMessage(caught, "Something went wrong."));
    } finally {
      setBusy(false);
    }
  };

  const choose = (next: AdminSection) => {
    setSection(next);
    setError("");
  };

  const label = account.name || account.email;

  return (
    <dialog
      className="ac"
      ref={dialogRef}
      aria-label="Administration"
      onClose={onClose}
    >
      <nav className="ac-nav" aria-label="Administration sections">
        <div className="ac-nav-title">
          <img src="/paper-appicon.svg" alt="" width={20} height={20} />
          Administration
        </div>
        <button
          type="button"
          className={`ac-nav-item${section === "users" ? " on" : ""}`}
          aria-current={section === "users" ? "page" : undefined}
          onClick={() => choose("users")}
        >
          <UsersRound size={15} strokeWidth={1.8} />
          Users
          <span className="ac-nav-count">{loaded ? users.length : ""}</span>
        </button>
        <button
          type="button"
          className={`ac-nav-item${section === "providers" ? " on" : ""}`}
          aria-current={section === "providers" ? "page" : undefined}
          onClick={() => choose("providers")}
        >
          <KeyRound size={15} strokeWidth={1.8} />
          Sign-in
          <span className="ac-nav-count">
            {loaded && providers.length > 0
              ? `${providers.length} provider${providers.length > 1 ? "s" : ""}`
              : ""}
          </span>
        </button>
        <button
          type="button"
          className={`ac-nav-item${section === "activity" ? " on" : ""}`}
          aria-current={section === "activity" ? "page" : undefined}
          onClick={() => choose("activity")}
        >
          <History size={15} strokeWidth={1.8} />
          Activity
        </button>
        <div className="ac-nav-foot">
          <b>{label}</b>
          {account.name ? account.email : null}
        </div>
      </nav>
      <section className="ac-main">
        <button
          type="button"
          className="ac-close"
          aria-label="Close"
          onClick={() => dialogRef.current?.close()}
        >
          <X size={15} />
        </button>
        {error ? (
          <div className="ac-error" role="alert">
            {error}
          </div>
        ) : null}
        {section === "users" ? (
          <AdminUsersPanel
            users={users}
            loaded={loaded}
            busy={busy}
            currentUserId={account.id}
            run={run}
          />
        ) : null}
        {section === "providers" ? (
          <AdminProvidersPanel
            providers={providers}
            settings={settings}
            redirectUrl={redirectUrl}
            loaded={loaded}
            busy={busy}
            run={run}
            setError={setError}
          />
        ) : null}
        {section === "activity" ? (
          <AdminActivityPanel setError={setError} />
        ) : null}
      </section>
    </dialog>
  );
}
