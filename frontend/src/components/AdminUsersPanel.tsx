import {
  Ban,
  Check,
  Copy,
  Lock,
  KeyRound,
  Mail,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import {
  createManagedUser,
  deleteManagedUser,
  resetManagedUserPassword,
  updateManagedUser,
} from "../lib/api";
import { copyText } from "../lib/copyText";
import { AdminInviteDrawer } from "./AdminInviteDrawer";
import { randomPassword } from "../lib/randomPassword";
import type { ManagedUser } from "../types/auth";
import type { AdminRunner } from "./adminShared";

type Pending = { id: string; kind: "password" | "delete" };

const emptyNewUser = {
  email: "",
  name: "",
  password: "",
  admin: false,
  mustChangePassword: true,
};

function initials(user: ManagedUser) {
  const source = (user.name || user.email).trim();
  const parts = source.split(/[\s@.]+/).filter(Boolean);
  return (
    parts
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join("") || "?"
  );
}

type AdminUsersPanelProps = {
  users: ManagedUser[];
  loaded: boolean;
  busy: boolean;
  currentUserId: string;
  run: AdminRunner;
};

export function AdminUsersPanel({
  users,
  loaded,
  busy,
  currentUserId,
  run,
}: AdminUsersPanelProps) {
  const [query, setQuery] = useState("");
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [password, setPassword] = useState("");
  const [resetMust, setResetMust] = useState(true);
  const [adding, setAdding] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [newUser, setNewUser] = useState(emptyNewUser);
  const [created, setCreated] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!menuFor) return;
    const onDown = (event: MouseEvent) => {
      if (!(event.target as Element).closest("[data-row-menu]")) {
        setMenuFor(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // Keep the dialog open: Escape only closes the menu.
        event.preventDefault();
        setMenuFor(null);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [menuFor]);

  const needle = query.trim().toLowerCase();
  const shown = needle
    ? users.filter((user) =>
        `${user.name} ${user.email}`.toLowerCase().includes(needle),
      )
    : users;
  const admins = users.filter((user) => user.isAdmin).length;

  const act = (action: () => Promise<unknown>, after?: () => void) => {
    setMenuFor(null);
    void run(action, after);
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
        setNewUser(emptyNewUser);
        setAdding(false);
      },
    );
  };

  const submitPassword = (event: FormEvent<HTMLFormElement>, id: string) => {
    event.preventDefault();
    void run(
      () => resetManagedUserPassword(id, password, resetMust),
      () => {
        setPending(null);
        setPassword("");
      },
    );
  };

  const togglePending = (id: string, kind: Pending["kind"]) => {
    setMenuFor(null);
    setPassword("");
    setPending(
      pending?.id === id && pending.kind === kind ? null : { id, kind },
    );
  };

  const copyPassword = async () => {
    if (await copyText(newUser.password)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <>
      <header className="ac-head">
        <div className="ac-grow">
          <h2>Users</h2>
          <p>People who can sign in to this Paper.</p>
        </div>
        <label className="ac-search">
          <Search size={15} strokeWidth={1.8} aria-hidden="true" />
          <input
            placeholder="Search by name or email"
            aria-label="Search users"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="ac-btn"
          disabled={busy}
          onClick={() => setInviting(true)}
        >
          <Mail size={15} strokeWidth={1.8} /> Invite
        </button>
        <button
          type="button"
          className="ac-btn pri"
          disabled={busy}
          onClick={() => {
            setCreated("");
            setAdding(true);
          }}
        >
          <Plus size={15} strokeWidth={1.8} /> Add user
        </button>
      </header>
      {created ? <div className="ac-notice">{created}</div> : null}
      <div className="ac-tr ac-thead" aria-hidden="true">
        <span>User</span>
        <span>Role</span>
        <span className="ac-c-method">Sign-in</span>
        <span className="ac-c-status">Status</span>
        <span />
      </div>
      <ul className="ac-table">
        {!loaded ? <li className="ac-empty">Loading…</li> : null}
        {loaded && shown.length === 0 ? (
          <li className="ac-empty">No one matches “{query}”.</li>
        ) : null}
        {shown.map((user) => {
          const self = user.id === currentUserId;
          const methods = [
            ...(user.hasPassword === false ? [] : ["Password"]),
            ...(user.providers ?? []),
          ];
          const open = pending?.id === user.id;
          return (
            <li
              key={user.id}
              className={user.disabled ? "ac-row off" : "ac-row"}
            >
              <div className={menuFor === user.id ? "ac-tr sel" : "ac-tr"}>
                <div className="ac-who">
                  <span className="ac-av" aria-hidden="true">
                    {initials(user)}
                  </span>
                  <div className="ac-who-text">
                    <div className="ac-nm">
                      {user.name || user.email}
                      {self ? (
                        <span className="ac-badge quiet">You</span>
                      ) : null}
                      {user.mustChangePassword ? (
                        <span className="ac-badge quiet">
                          Temporary password
                        </span>
                      ) : null}
                    </div>
                    <div className="ac-em">{user.email}</div>
                  </div>
                </div>
                <div>
                  {user.isAdmin ? (
                    <span className="ac-badge admin">
                      <ShieldCheck size={12} strokeWidth={1.9} />
                      Admin
                      {user.adminFromProvider && user.providers?.[0]
                        ? ` via ${user.providers[0]}`
                        : ""}
                    </span>
                  ) : (
                    <span className="ac-role">Member</span>
                  )}
                </div>
                <div className="ac-c-method ac-method">
                  {user.hasPassword === false ? (
                    <KeyRound size={15} strokeWidth={1.8} />
                  ) : (
                    <Lock size={15} strokeWidth={1.8} />
                  )}
                  <span>{methods.join(", ") || "None"}</span>
                </div>
                <div className="ac-c-status ac-status">
                  <span className={user.disabled ? "ac-dot off" : "ac-dot"} />
                  {user.disabled ? "Disabled" : "Active"}
                </div>
                <div className="ac-actions" data-row-menu>
                  <button
                    type="button"
                    className={menuFor === user.id ? "ac-icon on" : "ac-icon"}
                    aria-label={`Actions for ${user.name || user.email}`}
                    aria-haspopup="menu"
                    aria-expanded={menuFor === user.id}
                    disabled={busy}
                    onClick={() =>
                      setMenuFor(menuFor === user.id ? null : user.id)
                    }
                  >
                    <MoreHorizontal size={16} />
                  </button>
                  {menuFor === user.id ? (
                    <div
                      className="ac-menu"
                      role="menu"
                      aria-label={`Actions for ${user.name || user.email}`}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        disabled={user.isAdmin && user.adminFromProvider}
                        title={
                          user.adminFromProvider
                            ? "This role comes from the sign-in provider."
                            : undefined
                        }
                        onClick={() =>
                          act(() =>
                            updateManagedUser(user.id, {
                              admin: !user.isAdmin,
                            }),
                          )
                        }
                      >
                        <ShieldCheck size={15} strokeWidth={1.8} />
                        {user.isAdmin
                          ? "Remove administrator"
                          : "Make administrator"}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => togglePending(user.id, "password")}
                      >
                        <RefreshCw size={15} strokeWidth={1.8} />
                        Reset password…
                      </button>
                      {!self ? (
                        <>
                          <div className="ac-menu-sep" />
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() =>
                              act(() =>
                                updateManagedUser(user.id, {
                                  disabled: !user.disabled,
                                }),
                              )
                            }
                          >
                            <Ban size={15} strokeWidth={1.8} />
                            {user.disabled
                              ? "Enable account"
                              : "Disable account"}
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className="danger"
                            onClick={() => togglePending(user.id, "delete")}
                          >
                            <Trash2 size={15} strokeWidth={1.8} />
                            Delete account…
                          </button>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
              {open && pending?.kind === "password" ? (
                <form
                  className="ac-inline"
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
                  <label className="ac-check">
                    <input
                      type="checkbox"
                      checked={resetMust}
                      onChange={(event) => setResetMust(event.target.checked)}
                    />
                    <span>Ask them to choose a new one at next sign-in</span>
                  </label>
                  <button type="submit" className="ac-btn sm" disabled={busy}>
                    Set password
                  </button>
                  <small>They are signed out on every device.</small>
                </form>
              ) : null}
              {open && pending?.kind === "delete" ? (
                <div className="ac-inline">
                  <small>
                    This permanently removes {user.email}, their notes, folders
                    and images. This cannot be undone.
                  </small>
                  <button
                    type="button"
                    className="ac-btn sm danger"
                    disabled={busy}
                    onClick={() => act(() => deleteManagedUser(user.id))}
                  >
                    Delete permanently
                  </button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      <footer className="ac-foot">
        {users.length} account{users.length === 1 ? "" : "s"} · {admins}{" "}
        administrator{admins === 1 ? "" : "s"}
        <span className="ac-grow" />
        Signed-in sessions end when an account is disabled.
      </footer>
      {inviting ? (
        <AdminInviteDrawer onClose={() => setInviting(false)} />
      ) : null}
      {adding ? (
        <>
          <div className="ac-scrim" onClick={() => setAdding(false)} />
          <aside className="ac-drawer" aria-label="Add a user">
            <form className="ac-drawer-form new-user" onSubmit={submitNewUser}>
              <div className="ac-drawer-head">
                <div className="ac-grow">
                  <h3>Add a user</h3>
                  <p>They can sign in right away, even if sign-up is closed.</p>
                </div>
                <button
                  type="button"
                  className="ac-icon"
                  aria-label="Close"
                  onClick={() => setAdding(false)}
                >
                  <X size={15} />
                </button>
              </div>
              <div className="ac-drawer-body">
                <label className="ac-field">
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
                <label className="ac-field">
                  <span>
                    Name <i>(optional)</i>
                  </span>
                  <input
                    autoComplete="off"
                    value={newUser.name}
                    onChange={(event) =>
                      setNewUser({ ...newUser, name: event.target.value })
                    }
                  />
                </label>
                <div className="ac-field">
                  <div className="ac-field-row">
                    <label htmlFor="ac-new-password">Password</label>
                    <button
                      type="button"
                      className="ac-link"
                      onClick={() =>
                        setNewUser({ ...newUser, password: randomPassword() })
                      }
                    >
                      <RefreshCw size={12} strokeWidth={1.8} /> Generate
                    </button>
                  </div>
                  <div className="ac-input mono">
                    <input
                      id="ac-new-password"
                      required
                      minLength={8}
                      autoComplete="off"
                      spellCheck={false}
                      value={newUser.password}
                      onChange={(event) =>
                        setNewUser({ ...newUser, password: event.target.value })
                      }
                    />
                    <button
                      type="button"
                      className="ac-icon"
                      aria-label="Copy password"
                      disabled={!newUser.password}
                      onClick={() => void copyPassword()}
                    >
                      {copied ? <Check size={15} /> : <Copy size={15} />}
                    </button>
                  </div>
                  <small>At least 8 characters.</small>
                </div>
                <fieldset className="ac-seg">
                  <legend>Role</legend>
                  <label className={newUser.admin ? "" : "on"}>
                    <input
                      type="radio"
                      name="ac-role"
                      checked={!newUser.admin}
                      onChange={() => setNewUser({ ...newUser, admin: false })}
                    />
                    <b>Member</b>
                    <span>Writes and shares notes</span>
                  </label>
                  <label className={newUser.admin ? "on" : ""}>
                    <input
                      type="radio"
                      name="ac-role"
                      checked={newUser.admin}
                      onChange={() => setNewUser({ ...newUser, admin: true })}
                    />
                    <b>Administrator</b>
                    <span>Manages users and sign-in</span>
                  </label>
                </fieldset>
                <label className="ac-check">
                  <input
                    type="checkbox"
                    checked={newUser.mustChangePassword}
                    onChange={(event) =>
                      setNewUser({
                        ...newUser,
                        mustChangePassword: event.target.checked,
                      })
                    }
                  />
                  <span>
                    Ask them to choose their own password at first sign-in
                  </span>
                </label>
                <p className="ac-note">
                  Send them this password yourself. It is not shown again after
                  you create the account.
                </p>
              </div>
              <div className="ac-drawer-foot">
                <button
                  type="button"
                  className="ac-btn"
                  onClick={() => setAdding(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="ac-btn pri" disabled={busy}>
                  Create account
                </button>
              </div>
            </form>
          </aside>
        </>
      ) : null}
    </>
  );
}
