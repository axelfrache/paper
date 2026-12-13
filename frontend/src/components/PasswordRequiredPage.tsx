import { useState } from "react";
import type { FormEvent } from "react";
import { LogOut, ShieldCheck } from "lucide-react";
import { APIError, changePassword } from "../lib/api";
import { passwordStrength } from "../lib/passwordStrength";
import type { AuthUser } from "../types/auth";

type PasswordRequiredPageProps = {
  user: AuthUser;
  theme?: "light" | "dark";
  onLogout: () => Promise<void>;
};

/** Shown instead of the app while an administrator's temporary password is still in use. */
export function PasswordRequiredPage({
  user,
  theme = "light",
  onLogout,
}: PasswordRequiredPageProps) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const strength = passwordStrength(next);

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
      window.location.assign("/");
    } catch (caught) {
      setError(
        caught instanceof APIError
          ? caught.message
          : "Could not change the password.",
      );
      setBusy(false);
    }
  };

  return (
    <div className="su">
      <header className="su-top">
        <img
          className="su-logo"
          src={
            theme === "dark" ? "/paper-lockup-dark.svg" : "/paper-lockup.svg"
          }
          alt="Paper"
        />
      </header>
      <main className="su-stage">
        <form
          className="su-card"
          onSubmit={(event) => void submit(event)}
          aria-labelledby="pr-title"
        >
          <h2 id="pr-title">Choose a new password</h2>
          <p className="su-sub">
            {user.email} is using a password an administrator set. Choose your
            own to continue.
          </p>
          <div className="su-field">
            <label htmlFor="pr-current">Current password</label>
            <div className="su-input">
              <input
                id="pr-current"
                type="password"
                required
                autoComplete="current-password"
                value={current}
                disabled={busy}
                onChange={(event) => setCurrent(event.target.value)}
              />
            </div>
          </div>
          <div className="su-field">
            <label htmlFor="pr-new">New password</label>
            <div className="su-input">
              <input
                id="pr-new"
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={next}
                disabled={busy}
                onChange={(event) => setNext(event.target.value)}
              />
            </div>
            <div className="su-meter" aria-hidden="true">
              {[1, 2, 3].map((segment) => (
                <i
                  key={segment}
                  className={segment <= strength.level ? "f" : ""}
                />
              ))}
            </div>
            <small className="su-meter-text">{strength.label}</small>
          </div>
          <div className="su-field">
            <label htmlFor="pr-confirm">Repeat the new password</label>
            <div className="su-input">
              <input
                id="pr-confirm"
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={confirm}
                disabled={busy}
                onChange={(event) => setConfirm(event.target.value)}
              />
            </div>
          </div>
          {error ? (
            <div className="su-error" role="alert">
              {error}
            </div>
          ) : null}
          <button type="submit" className="su-go" disabled={busy}>
            <ShieldCheck size={16} strokeWidth={1.8} />
            {busy ? "Saving" : "Save and continue"}
          </button>
          <button
            type="button"
            className="su-out"
            onClick={() => void onLogout()}
          >
            <LogOut size={14} /> Sign out
          </button>
        </form>
      </main>
    </div>
  );
}
