import { useEffect, useId, useRef, useState } from "react";
import { LockKeyhole, Users, X } from "lucide-react";
import { ParticipantAvatar } from "./ParticipantAvatar";
import { Select } from "./Select";
import {
  listShares,
  searchUsers,
  shareNote,
  shareNoteWithUser,
  unshareNote,
  type UserSuggestion,
} from "../lib/api";
import { useBackLayer } from "../lib/useBackLayer";
import { canShareNote, type Note, type NoteShare } from "../types/note";

type GrantableRole = Exclude<NoteShare["role"], "owner">;
const roles: Array<{
  value: GrantableRole;
  label: string;
  description: string;
}> = [
  { value: "viewer", label: "Viewer", description: "Can read this note." },
  {
    value: "editor",
    label: "Editor",
    description: "Can read and edit this note.",
  },
  {
    value: "collaborator",
    label: "Collaborator",
    description: "Can edit this note and manage access.",
  },
];
const roleLabel = (role: NoteShare["role"]) =>
  role === "owner" ? "Owner" : roles.find((item) => item.value === role)?.label;

type Props = {
  note: Note;
  currentUserId: string;
  onLeft: () => void;
  onSharedChange: (shared: boolean, participants: NoteShare[]) => void;
  onClose: () => void;
};

export function ShareDialog({
  note,
  currentUserId,
  onLeft,
  onSharedChange,
  onClose,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [shares, setShares] = useState<NoteShare[] | null>(null);
  const [email, setEmail] = useState("");
  const [suggestions, setSuggestions] = useState<UserSuggestion[]>([]);
  const [active, setActive] = useState(-1);
  const [picked, setPicked] = useState<UserSuggestion | null>(null);
  const suggestionsId = useId();
  const [role, setRole] = useState<GrantableRole>("editor");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [retry, setRetry] = useState(0);
  const [removing, setRemoving] = useState<NoteShare | null>(null);
  const self = shares?.find((share) => share.userId === currentUserId);
  const manage = canShareNote({ role: self?.role ?? note.role });
  useBackLayer(true, () => (busy ? false : onClose()));

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    return () => previous?.focus();
  }, []);

  useEffect(() => {
    let active = true;
    setShares(null);
    setError("");
    listShares(note.id).then(
      (result) => {
        if (active) setShares(result);
      },
      (err: unknown) => {
        if (active)
          setError(
            err instanceof Error ? err.message : "Could not load access.",
          );
      },
    );
    return () => {
      active = false;
    };
  }, [note.id, retry]);

  // Suggest people by name; emails stay typed in full since search never matches them.
  useEffect(() => {
    const query = email.trim();
    setSuggestions([]);
    setActive(-1);
    if (!manage || picked || query.length < 2 || query.includes("@")) return;
    let active = true;
    const timer = window.setTimeout(() => {
      searchUsers(query).then(
        (users) => {
          if (active) setSuggestions(users);
        },
        () => {},
      );
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [email, manage, picked]);
  const options = suggestions.filter(
    (user) => !shares?.some((share) => share.userId === user.userId),
  );
  const pick = (user: UserSuggestion) => {
    setPicked(user);
    setEmail(user.name);
  };

  const sharedChange = useRef(onSharedChange);
  sharedChange.current = onSharedChange;
  const shared = shares?.some((share) => share.role !== "owner");
  useEffect(() => {
    if (shared !== undefined && shares)
      sharedChange.current(shared, shared ? shares : []);
  }, [shared, shares]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update access.");
    } finally {
      setBusy(false);
    }
  };

  const upsert = (share: NoteShare) =>
    setShares((current) => {
      const existing = current?.some((item) => item.userId === share.userId);
      return existing
        ? current!.map((item) => (item.userId === share.userId ? share : item))
        : [...(current ?? []), share];
    });

  return (
    <dialog
      ref={dialog}
      className="folder-dialog share-dialog"
      aria-labelledby="share-dialog-title"
      aria-describedby="share-dialog-description"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div className="folder-dialog-body">
        <header>
          <div className="share-heading">
            <Users size={20} aria-hidden="true" />
            <h2 id="share-dialog-title">Share note</h2>
          </div>
          <button
            type="button"
            aria-label="Close"
            disabled={busy}
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>
        <p id="share-dialog-description" className="share-note-title">
          {note.title || "Untitled"}
        </p>
        {manage && (
          <form
            className="share-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (busy || !shares || !email.trim()) return;
              void run(async () => {
                upsert(
                  await (picked
                    ? shareNoteWithUser(note.id, picked.userId, role)
                    : shareNote(note.id, email.trim(), role)),
                );
                setEmail("");
                setPicked(null);
                setNotice("Access saved. No email was sent.");
              });
            }}
          >
            <label htmlFor="share-email">Give someone access</label>
            <div className="share-recipient">
              <input
                id="share-email"
                type="text"
                required
                autoComplete="off"
                placeholder="Name or name@example.com"
                value={email}
                disabled={busy || !shares}
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={options.length > 0}
                aria-controls={options.length ? suggestionsId : undefined}
                aria-activedescendant={
                  active >= 0 ? `${suggestionsId}-${active}` : undefined
                }
                aria-describedby="share-email-help"
                onChange={(event) => {
                  setPicked(null);
                  setEmail(event.target.value);
                }}
                onBlur={() => setSuggestions([])}
                onKeyDown={(event) => {
                  if (!options.length) return;
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    const step = event.key === "ArrowDown" ? 1 : -1;
                    setActive(
                      active < 0 && step < 0
                        ? options.length - 1
                        : (active + step + options.length) % options.length,
                    );
                  } else if (event.key === "Enter" && active >= 0) {
                    event.preventDefault();
                    pick(options[active]);
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    setSuggestions([]);
                  }
                }}
              />
              {options.length > 0 && (
                <div
                  id={suggestionsId}
                  role="listbox"
                  aria-label="Suggested people"
                  className="paper-select-menu share-suggestions"
                >
                  {options.map((user, index) => (
                    <div
                      key={user.userId}
                      id={`${suggestionsId}-${index}`}
                      role="option"
                      aria-selected={active === index}
                      className={`paper-select-option${active === index ? " is-active" : ""}`}
                      onPointerMove={() => setActive(index)}
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => pick(user)}
                    >
                      <ParticipantAvatar
                        person={{ ...user, email: "", role: "viewer" }}
                        variant="dialog"
                      />
                      <span>
                        <strong>{user.name}</strong>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="share-add-controls">
              <Select
                label="Role"
                describedBy="share-role-help"
                value={role}
                options={roles}
                disabled={busy || !shares}
                onChange={setRole}
              />
              <button
                className="folder-primary"
                type="submit"
                disabled={busy || !shares || !email.trim()}
              >
                Add person
              </button>
            </div>
            <p id="share-role-help">
              {roles.find((item) => item.value === role)?.description}
            </p>
            <p id="share-email-help">
              Type a name to pick someone, or the email of anyone who has signed
              in to this Paper instance. No invitation email is sent.
            </p>
          </form>
        )}
        <section
          className="share-access"
          aria-labelledby="share-access-title"
          aria-busy={busy || (shares === null && !error)}
        >
          <h3 id="share-access-title">
            People with access {shares && <span>{shares.length}</span>}
          </h3>
          {shares === null && !error && <p role="status">Loading access…</p>}
          {shares === null && error && (
            <button
              type="button"
              className="share-retry"
              onClick={() => setRetry((value) => value + 1)}
            >
              Retry loading access
            </button>
          )}
          <ul className="share-list" aria-label="People with access">
            {shares?.map((share) => {
              const isSelf = share.userId === currentUserId;
              const owner = share.role === "owner";
              const name =
                share.name ||
                share.email ||
                (owner ? "Note owner" : "Paper user");
              return (
                <li key={share.userId}>
                  <ParticipantAvatar person={share} variant="dialog" />
                  <div className="share-person">
                    <strong>
                      {name}
                      {isSelf && <span> (you)</span>}
                    </strong>
                    {share.email && <small>{share.email}</small>}
                    {share.pending && <small>Invitation pending</small>}
                    <small>
                      {owner
                        ? "Owns this note and manages access."
                        : roles.find((item) => item.value === share.role)
                            ?.description}
                    </small>
                  </div>
                  <div className="share-person-actions">
                    {manage && !owner && !isSelf && share.email ? (
                      <Select
                        label={`Role for ${share.email}`}
                        value={share.role as GrantableRole}
                        options={roles}
                        disabled={busy || removing !== null}
                        onChange={(next) => {
                          void run(async () => {
                            upsert(await shareNote(note.id, share.email, next));
                            setNotice(`Role updated for ${name}.`);
                          });
                        }}
                      />
                    ) : (
                      <span className="share-role-badge">
                        {roleLabel(share.role)}
                      </span>
                    )}
                    {!owner && (manage || isSelf) && (
                      <button
                        type="button"
                        disabled={busy || removing !== null}
                        aria-label={
                          isSelf ? "Leave note" : `Remove access for ${name}`
                        }
                        onClick={() => {
                          setRemoving(share);
                          setError("");
                          setNotice("");
                        }}
                      >
                        {isSelf ? "Leave" : "Remove"}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {shares && !shared && (
            <p className="share-private">
              <LockKeyhole size={14} aria-hidden="true" />
              Only you have access. Add someone to collaborate.
            </p>
          )}
        </section>
        {removing && (
          <div
            className="share-confirm"
            role="group"
            aria-label="Confirm access removal"
          >
            <p>
              {removing.userId === currentUserId
                ? "Leave this note? Someone with sharing permissions will need to add you again."
                : `Remove access for ${removing.name || removing.email}? They will no longer be able to open this note.`}
            </p>
            <div>
              <button
                type="button"
                disabled={busy}
                onClick={() => setRemoving(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="share-danger"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await unshareNote(note.id, removing.userId);
                    setShares((current) =>
                      (current ?? []).filter(
                        (item) => item.userId !== removing.userId,
                      ),
                    );
                    setRemoving(null);
                    setNotice("Access removed.");
                    if (removing.userId === currentUserId) onLeft();
                  })
                }
              >
                {removing.userId === currentUserId
                  ? "Leave note"
                  : "Remove access"}
              </button>
            </div>
          </div>
        )}
        {error && (
          <p className="folder-error" role="alert">
            {error}
          </p>
        )}
        <p className="share-status" role="status">
          {busy ? "Saving access…" : notice}
        </p>
        <footer className="share-footer">
          <span>
            <LockKeyhole size={14} aria-hidden="true" />
            Only people listed here can access this note.
          </span>
          <button type="button" disabled={busy} onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </dialog>
  );
}
