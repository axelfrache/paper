import { Check, Copy, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import {
  createInvitation,
  listInvitations,
  revokeInvitation,
} from "../lib/api";
import { copyText } from "../lib/copyText";
import type { InvitationView } from "../types/auth";
import { adminMessage } from "./adminShared";

type AdminInviteDrawerProps = {
  onClose: () => void;
};

const inviteUrl = (token: string) =>
  `${window.location.origin}/invite/${encodeURIComponent(token)}`;

/** Invites someone with a link: they choose their own password, the administrator never sees it. */
export function AdminInviteDrawer({ onClose }: AdminInviteDrawerProps) {
  const [email, setEmail] = useState("");
  const [admin, setAdmin] = useState(false);
  const [link, setLink] = useState("");
  const [pending, setPending] = useState<InvitationView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const refresh = useCallback(async () => {
    setPending(await listInvitations());
  }, []);

  useEffect(() => {
    refresh().catch((caught) =>
      setError(adminMessage(caught, "Could not load the invitations.")),
    );
  }, [refresh]);

  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const created = await createInvitation({ email: email.trim(), admin });
      setLink(inviteUrl(created.token));
      setEmail("");
      setAdmin(false);
      await refresh();
    } catch (caught) {
      setError(adminMessage(caught, "Could not create the invitation."));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    setBusy(true);
    setError("");
    try {
      await revokeInvitation(id);
      await refresh();
    } catch (caught) {
      setError(adminMessage(caught, "Could not revoke the invitation."));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (await copyText(link)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <>
      <div className="ac-scrim" onClick={onClose} />
      <aside className="ac-drawer" aria-label="Invite someone">
        <div className="ac-drawer-form invite">
          <div className="ac-drawer-head">
            <div className="ac-grow">
              <h3>Invite someone</h3>
              <p>They choose their own password. The link works once.</p>
            </div>
            <button
              type="button"
              className="ac-icon"
              aria-label="Close"
              onClick={onClose}
            >
              <X size={15} />
            </button>
          </div>
          <div className="ac-drawer-body">
            {error ? (
              <div className="ac-error ac-flush" role="alert">
                {error}
              </div>
            ) : null}
            {link ? (
              <div className="ac-field">
                <span>Send this link</span>
                <div className="ac-input mono">
                  <input
                    readOnly
                    value={link}
                    aria-label="Invitation link"
                    onFocus={(event) => event.currentTarget.select()}
                  />
                  <button
                    type="button"
                    className="ac-icon"
                    aria-label="Copy link"
                    onClick={() => void copy()}
                  >
                    {copied ? <Check size={15} /> : <Copy size={15} />}
                  </button>
                </div>
                <small>
                  Valid for 7 days. It is not shown again: copy it now.
                </small>
              </div>
            ) : null}
            <form className="ac-drawer-form-inner" onSubmit={create}>
              <label className="ac-field">
                <span>
                  Email <i>(optional)</i>
                </span>
                <input
                  type="email"
                  autoComplete="off"
                  placeholder="Anyone with the link, or one address"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </label>
              <label className="ac-check">
                <input
                  type="checkbox"
                  checked={admin}
                  onChange={(event) => setAdmin(event.target.checked)}
                />
                <span>Make them an administrator</span>
              </label>
              <button type="submit" className="ac-btn pri" disabled={busy}>
                {link ? "Create another link" : "Create link"}
              </button>
            </form>
            <div className="ac-field">
              <span>Pending invitations</span>
              {pending.length === 0 ? (
                <small>No pending invitation.</small>
              ) : (
                <ul className="ac-pending">
                  {pending.map((invitation) => (
                    <li key={invitation.id}>
                      <div className="ac-grow">
                        <b>{invitation.email || "Anyone with the link"}</b>
                        <small>
                          {invitation.admin ? "Administrator · " : ""}
                          expires{" "}
                          {new Date(invitation.expiresAt).toLocaleDateString()}
                        </small>
                      </div>
                      <button
                        type="button"
                        className="ac-btn sm danger"
                        disabled={busy}
                        onClick={() => void revoke(invitation.id)}
                      >
                        Revoke
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      </aside>
    </>
  );
}
