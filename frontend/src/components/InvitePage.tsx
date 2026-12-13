import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ShieldCheck } from "lucide-react";
import { acceptInvitation, APIError, lookupInvitation } from "../lib/api";
import { passwordStrength } from "../lib/passwordStrength";
import type { InvitationInfo } from "../types/auth";

type InvitePageProps = {
  token: string;
  theme?: "light" | "dark";
};

/** Opened from an invitation link: the person creates their account with a password of their own. */
export function InvitePage({ token, theme = "light" }: InvitePageProps) {
  const [info, setInfo] = useState<InvitationInfo | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const strength = passwordStrength(password);

  useEffect(() => {
    lookupInvitation(token)
      .then((found) => {
        setInfo(found);
        setEmail(found.email);
      })
      .catch(() => setInvalid(true))
      .finally(() => setLoaded(true));
  }, [token]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await acceptInvitation(token, { email, name, password });
      window.location.assign(result.redirectTo || "/");
    } catch (caught) {
      setError(
        caught instanceof APIError
          ? caught.message
          : "Something went wrong. Try again.",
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
        {!loaded ? null : invalid || !info ? (
          <section className="su-card" role="alert">
            <h2>This invitation does not work</h2>
            <p className="su-sub">
              The link was already used, has expired or was revoked. Ask the
              person who invited you for a new one.
            </p>
            <a className="su-go" href="/">
              Go to Paper
            </a>
          </section>
        ) : (
          <form
            className="su-card"
            onSubmit={(event) => void submit(event)}
            aria-labelledby="iv-title"
          >
            <h2 id="iv-title">You are invited to Paper</h2>
            <p className="su-sub">
              Create your account and choose your own password.
            </p>
            <div className="su-field">
              <label htmlFor="iv-name">
                Name <i>(optional)</i>
              </label>
              <div className="su-input">
                <input
                  id="iv-name"
                  autoComplete="name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
            </div>
            <div className="su-field">
              <label htmlFor="iv-email">Email</label>
              <div className="su-input">
                <input
                  id="iv-email"
                  type="email"
                  required
                  autoComplete="email"
                  readOnly={info.email !== ""}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </div>
            </div>
            <div className="su-field">
              <label htmlFor="iv-password">Password</label>
              <div className="su-input">
                <input
                  id="iv-password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  placeholder="At least 8 characters"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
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
            {error ? (
              <div className="su-error" role="alert">
                {error}
              </div>
            ) : null}
            <button type="submit" className="su-go" disabled={busy}>
              <ShieldCheck size={16} strokeWidth={1.8} />
              {busy ? "Creating account" : "Create my account"}
            </button>
          </form>
        )}
      </main>
    </div>
  );
}
