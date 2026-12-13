import { KeyRound } from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import { APIError, changePassword } from "../lib/api";

/** Lets a signed-in account with a password replace it. Other devices are signed out. */
export function ChangePassword() {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  const reset = () => {
    setCurrent("");
    setNext("");
    setConfirm("");
    setError("");
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (next !== confirm) {
      setError("The two new passwords do not match.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await changePassword(current, next);
      reset();
      setOpen(false);
      setDone(true);
    } catch (caught) {
      setError(
        caught instanceof APIError
          ? caught.message
          : "Could not change the password.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="account-password" aria-label="Password">
      {open ? (
        <form onSubmit={(event) => void submit(event)}>
          <strong>Change password</strong>
          <label className="account-field">
            <span>Current password</span>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={current}
              disabled={busy}
              onChange={(event) => setCurrent(event.target.value)}
            />
          </label>
          <label className="account-field">
            <span>New password</span>
            <input
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={next}
              disabled={busy}
              onChange={(event) => setNext(event.target.value)}
            />
          </label>
          <label className="account-field">
            <span>Repeat the new password</span>
            <input
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={confirm}
              disabled={busy}
              onChange={(event) => setConfirm(event.target.value)}
            />
          </label>
          <span>At least 8 characters. Your other devices are signed out.</span>
          {error ? <div className="account-error">{error}</div> : null}
          <div className="account-danger-actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                reset();
                setOpen(false);
              }}
            >
              Cancel
            </button>
            <button type="submit" disabled={busy}>
              Change password
            </button>
          </div>
        </form>
      ) : (
        <>
          <button
            type="button"
            className="account-manage-users"
            onClick={() => {
              setDone(false);
              setOpen(true);
            }}
          >
            <KeyRound size={14} /> Change password
          </button>
          {done ? (
            <span role="status">
              Password changed. Your other devices were signed out.
            </span>
          ) : null}
        </>
      )}
    </section>
  );
}
