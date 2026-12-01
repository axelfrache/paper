import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { listShares, shareNote, unshareNote } from "../lib/api";
import { useBackLayer } from "../lib/useBackLayer";
import { canShareNote, type Note, type NoteShare } from "../types/note";

const roles: Array<{ value: NoteShare["role"]; label: string }> = [
  { value: "viewer", label: "Viewer · can read" },
  { value: "editor", label: "Editor · can edit" },
  { value: "collaborator", label: "Collaborator · can edit and share" },
];

type Props = {
  note: Note;
  currentUserId: string;
  onLeft: () => void;
  onSharedChange: (shared: boolean) => void;
  onClose: () => void;
};

export function ShareDialog({ note, currentUserId, onLeft, onSharedChange, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [shares, setShares] = useState<NoteShare[] | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<NoteShare["role"]>("editor");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const manage = canShareNote(note);
  useBackLayer(true, () => (busy ? false : onClose()));

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    return () => previous?.focus();
  }, []);

  useEffect(() => {
    listShares(note.id).then(setShares, (err: unknown) =>
      setError(err instanceof Error ? err.message : "Could not load access."),
    );
  }, [note.id]);

  const sharedChange = useRef(onSharedChange);
  sharedChange.current = onSharedChange;
  useEffect(() => {
    if (shares) sharedChange.current(shares.length > 0);
  }, [shares?.length]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update access.");
    } finally {
      setBusy(false);
    }
  };

  const upsert = (share: NoteShare) =>
    setShares((current) => [
      ...(current ?? []).filter((item) => item.userId !== share.userId),
      share,
    ]);

  const remove = (share: NoteShare) =>
    run(async () => {
      await unshareNote(note.id, share.userId);
      setShares((current) => (current ?? []).filter((item) => item.userId !== share.userId));
      if (share.userId === currentUserId) onLeft();
    });

  return (
    <dialog
      ref={dialog}
      className="folder-dialog share-dialog"
      aria-labelledby="share-dialog-title"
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
          <h2 id="share-dialog-title">Share “{note.title || "Untitled"}”</h2>
          <button type="button" aria-label="Close" disabled={busy} onClick={onClose}>
            <X size={18} />
          </button>
        </header>
        {manage ? (
          <form
            className="share-form"
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                upsert(await shareNote(note.id, email.trim(), role));
                setEmail("");
              });
            }}
          >
            <input
              type="email"
              required
              autoFocus
              aria-label="Email"
              placeholder="name@example.com"
              value={email}
              disabled={busy}
              onChange={(event) => setEmail(event.target.value)}
            />
            <select
              aria-label="Role"
              value={role}
              disabled={busy}
              onChange={(event) => setRole(event.target.value as NoteShare["role"])}
            >
              {roles.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
            <button className="folder-primary" type="submit" disabled={busy || !email.trim()}>
              Invite
            </button>
          </form>
        ) : null}
        <ul className="share-list" aria-label="People with access">
          {shares === null && !error ? <li>Loading…</li> : null}
          {shares?.length === 0 ? <li>Only you have access.</li> : null}
          {shares?.map((share) => (
            <li key={share.userId}>
              <span>
                <strong>{share.name || share.email || share.userId}</strong>
                {share.name && share.email ? <small>{share.email}</small> : null}
              </span>
              {manage ? (
                <select
                  aria-label={`Role for ${share.email || share.name}`}
                  value={share.role}
                  disabled={busy}
                  onChange={(event) => {
                    const next = event.target.value as NoteShare["role"];
                    void run(async () => upsert(await shareNote(note.id, share.email, next)));
                  }}
                >
                  {roles.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.value}
                    </option>
                  ))}
                </select>
              ) : (
                <em>{share.role}</em>
              )}
              {manage || share.userId === currentUserId ? (
                <button type="button" disabled={busy} onClick={() => void remove(share)}>
                  {share.userId === currentUserId ? "Leave" : "Remove"}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        {error ? <p className="folder-error" role="alert">{error}</p> : null}
      </div>
    </dialog>
  );
}
