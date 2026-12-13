import { ShieldCheck, Trash2, UserPlus, UsersRound, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  APIError,
  createManagedUser,
  deleteManagedUser,
  getAdminSettings,
  listManagedUsers,
  resetManagedUserPassword,
  setRegistrationEnabled,
  updateManagedUser,
} from "../lib/api";
import { randomPassword } from "../lib/randomPassword";
import type { AdminSettings, ManagedUser } from "../types/auth";

type AdminUsersProps = {
  currentUserId: string;
  onClose: () => void;
};

type Pending = { id: string; kind: "password" | "delete" };

/** Account administration for an instance with local accounts. */
export function AdminUsers({ currentUserId, onClose }: AdminUsersProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [password, setPassword] = useState("");
  const [adding, setAdding] = useState(false);
  const [newUser, setNewUser] = useState({
    email: "",
    name: "",
    password: "",
    admin: false,
  });
  const [created, setCreated] = useState("");

  const refresh = useCallback(async () => {
    const [nextUsers, nextSettings] = await Promise.all([
      listManagedUsers(),
      getAdminSettings(),
    ]);
    setUsers(nextUsers);
    setSettings(nextSettings);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    refresh()
      .catch((caught) => setError(message(caught, "Could not load users.")))
      .finally(() => setLoaded(true));
  }, [refresh]);

  const run = async (action: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError("");
    try {
      await action();
      await refresh();
      setPending(null);
      setPassword("");
      after?.();
    } catch (caught) {
      setError(message(caught, "Something went wrong."));
    } finally {
      setBusy(false);
    }
  };

  const submitNewUser = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const email = newUser.email.trim();
    setCreated("");
    void run(
      () => createManagedUser({ ...newUser, email }),
      () => {
        setCreated(
          `${email} can now sign in. Send them the password: it is not shown again.`,
        );
        setNewUser({ email: "", name: "", password: "", admin: false });
        setAdding(false);
      },
    );
  };

  const submitPassword = (event: FormEvent<HTMLFormElement>, id: string) => {
    event.preventDefault();
    void run(() => resetManagedUserPassword(id, password));
  };

  return (
    <dialog
      className="admin-dialog"
      ref={dialogRef}
      aria-label="Users"
      onClose={onClose}
    >
      <header>
        <div className="account-dialog-icon">
          <UsersRound size={17} strokeWidth={1.8} />
        </div>
        <strong>Users</strong>
        <button
          type="button"
          onClick={() => dialogRef.current?.close()}
          aria-label="Close"
        >
          <X size={15} />
        </button>
      </header>
      {settings ? (
        <label className="admin-setting">
          <input
            type="checkbox"
            checked={settings.registrationEnabled}
            disabled={busy || settings.registrationLocked}
            onChange={(event) =>
              void run(() => setRegistrationEnabled(event.target.checked))
            }
          />
          <span>
            Allow people to create their own account
            {settings.registrationLocked ? (
              <small>Set by AUTH_REGISTRATION_ENABLED on the server.</small>
            ) : null}
          </span>
        </label>
      ) : null}
      {error ? (
        <div className="admin-error" role="alert">
          {error}
        </div>
      ) : null}
      {created ? <div className="admin-notice">{created}</div> : null}
      {adding ? (
        <form className="admin-form admin-new-user" onSubmit={submitNewUser}>
          <label>
            <span>Email</span>
            <input
              type="email"
              required
              autoComplete="off"
              value={newUser.email}
              onChange={(event) =>
                setNewUser({ ...newUser, email: event.target.value })
              }
            />
          </label>
          <label>
            <span>Name (optional)</span>
            <input
              autoComplete="off"
              value={newUser.name}
              onChange={(event) =>
                setNewUser({ ...newUser, name: event.target.value })
              }
            />
          </label>
          <div className="admin-form-row">
            <label>
              <span>Password</span>
              <input
                required
                minLength={8}
                autoComplete="off"
                spellCheck={false}
                value={newUser.password}
                onChange={(event) =>
                  setNewUser({ ...newUser, password: event.target.value })
                }
              />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                setNewUser({ ...newUser, password: randomPassword() })
              }
            >
              Generate
            </button>
          </div>
          <label className="admin-check">
            <input
              type="checkbox"
              checked={newUser.admin}
              onChange={(event) =>
                setNewUser({ ...newUser, admin: event.target.checked })
              }
            />
            <span>Administrator</span>
          </label>
          <div className="admin-form-row">
            <button type="submit" disabled={busy}>
              Create account
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setAdding(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="admin-footer admin-add">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setCreated("");
              setAdding(true);
            }}
          >
            <UserPlus size={13} /> Add a user
          </button>
        </div>
      )}
      <ul className="admin-users">
        {!loaded ? <li className="admin-empty">Loading…</li> : null}
        {users.map((user) => {
          const self = user.id === currentUserId;
          return (
            <li key={user.id} data-disabled={user.disabled || undefined}>
              <div className="admin-user-row">
                <div className="admin-user-name">
                  <strong>{user.name || user.email}</strong>
                  <small>{user.email}</small>
                </div>
                <div className="admin-user-badges">
                  {user.isAdmin ? (
                    <span>
                      <ShieldCheck size={11} /> Admin
                      {user.adminFromProvider ? " (provider)" : ""}
                    </span>
                  ) : null}
                  {user.disabled ? <span>Disabled</span> : null}
                  {self ? <span>You</span> : null}
                </div>
              </div>
              <div className="admin-user-actions">
                <button
                  type="button"
                  disabled={busy || (user.isAdmin && user.adminFromProvider)}
                  title={
                    user.adminFromProvider
                      ? "This role comes from the sign-in provider."
                      : undefined
                  }
                  onClick={() =>
                    void run(() =>
                      updateManagedUser(user.id, { admin: !user.isAdmin }),
                    )
                  }
                >
                  {user.isAdmin ? "Remove admin" : "Make admin"}
                </button>
                {!self ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void run(() =>
                        updateManagedUser(user.id, {
                          disabled: !user.disabled,
                        }),
                      )
                    }
                  >
                    {user.disabled ? "Enable" : "Disable"}
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setPassword("");
                    setPending(
                      pending?.id === user.id && pending.kind === "password"
                        ? null
                        : { id: user.id, kind: "password" },
                    );
                  }}
                >
                  Reset password
                </button>
                {!self ? (
                  <button
                    type="button"
                    className="danger"
                    disabled={busy}
                    onClick={() =>
                      setPending(
                        pending?.id === user.id && pending.kind === "delete"
                          ? null
                          : { id: user.id, kind: "delete" },
                      )
                    }
                  >
                    <Trash2 size={12} /> Delete
                  </button>
                ) : null}
              </div>
              {pending?.id === user.id && pending.kind === "password" ? (
                <form
                  className="admin-user-panel"
                  onSubmit={(event) => submitPassword(event, user.id)}
                >
                  <input
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    aria-label={`New password for ${user.email}`}
                    placeholder="New password, at least 8 characters"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                  <button type="submit" disabled={busy}>
                    Set password
                  </button>
                  <small>They are signed out on every device.</small>
                </form>
              ) : null}
              {pending?.id === user.id && pending.kind === "delete" ? (
                <div className="admin-user-panel">
                  <small>
                    This permanently removes {user.email}, their notes, folders
                    and images. This cannot be undone.
                  </small>
                  <button
                    type="button"
                    className="danger"
                    disabled={busy}
                    onClick={() => void run(() => deleteManagedUser(user.id))}
                  >
                    Delete permanently
                  </button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </dialog>
  );
}

function message(caught: unknown, fallback: string) {
  return caught instanceof APIError ? caught.message : fallback;
}
