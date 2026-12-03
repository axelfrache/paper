import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, X } from "lucide-react";
import { answerShareInvite, listShareInvites } from "../lib/api";
import { useBackLayer } from "../lib/useBackLayer";
import type { ShareInvite } from "../types/note";

const pollMs = 60_000;

type Props = {
  onAccepted: (noteId: string) => void;
  onCountChange: (count: number) => void;
};

export function NotificationBell({ onAccepted, onCountChange }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [invites, setInvites] = useState<ShareInvite[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const refresh = useCallback(() => {
    listShareInvites().then(setInvites, () => undefined);
  }, []);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, pollMs);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);

  const close = () => {
    dialog.current?.close();
    setOpen(false);
  };
  useBackLayer(open, () => (busy ? false : close()));

  const answer = async (invite: ShareInvite, accept: boolean) => {
    setBusy(invite.noteId);
    setError("");
    try {
      await answerShareInvite(invite.noteId, accept);
      setInvites((current) =>
        current.filter((item) => item.noteId !== invite.noteId),
      );
      if (accept) {
        close();
        onAccepted(invite.noteId);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not answer the invitation.",
      );
      refresh();
    } finally {
      setBusy("");
    }
  };

  const count = invites.length;
  const countChange = useRef(onCountChange);
  countChange.current = onCountChange;
  useEffect(() => countChange.current(count), [count]);
  return (
    <>
      <button
        type="button"
        className="collapse-button notification-bell"
        aria-label={count ? `Notifications, ${count} new` : "Notifications"}
        onClick={() => {
          refresh();
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        <Bell size={15} strokeWidth={1.9} />
        {count ? (
          <span className="notification-badge">{count > 9 ? "9+" : count}</span>
        ) : null}
      </button>
      <dialog
        ref={dialog}
        className="folder-dialog share-dialog"
        aria-labelledby="notifications-title"
        onCancel={(event) => {
          event.preventDefault();
          if (!busy) close();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget && !busy) close();
        }}
      >
        {open ? (
          <div className="folder-dialog-body">
            <header>
              <h2 id="notifications-title">Notifications</h2>
              <button
                type="button"
                aria-label="Close"
                disabled={!!busy}
                onClick={close}
              >
                <X size={18} />
              </button>
            </header>
            <ul className="share-list" aria-label="Share invitations">
              {count === 0 ? <li>No new notifications.</li> : null}
              {invites.map((invite) => (
                <li key={invite.noteId}>
                  <span>
                    <strong>{invite.noteTitle || "Untitled"}</strong>
                    <small>
                      {invite.ownerName || invite.ownerEmail || "Someone"}{" "}
                      shared this note with you as {invite.role}
                    </small>
                  </span>
                  <button
                    type="button"
                    disabled={!!busy}
                    onClick={() => void answer(invite, false)}
                  >
                    Decline
                  </button>
                  <button
                    type="button"
                    className="folder-primary"
                    disabled={!!busy}
                    onClick={() => void answer(invite, true)}
                  >
                    Accept
                  </button>
                </li>
              ))}
            </ul>
            {error ? (
              <p className="folder-error" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        ) : null}
      </dialog>
    </>
  );
}
