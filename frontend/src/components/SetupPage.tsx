import { useState } from "react";
import type { FormEvent } from "react";
import { KeyRound } from "lucide-react";
import { APIError, setupInstance } from "../lib/api";

/** First run of a local instance: creates the administrator. */
export function SetupPage() {
  const [token, setToken] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setFormError(null);
    try {
      const result = await setupInstance({ token, email, name, password });
      window.location.assign(result.redirectTo || "/");
    } catch (caught) {
      setFormError(
        caught instanceof APIError
          ? caught.message
          : "Something went wrong. Try again.",
      );
      setSubmitting(false);
    }
  };

  return (
    <div className="login-page">
      <header className="login-header">
        <img src="/paper-appicon.svg" alt="Paper" />
      </header>
      <main className="login-main">
        <section className="login-panel">
          <div className="login-copy">
            <h1>Set up Paper</h1>
            <p>
              Create the administrator account. The setup token is printed in
              the Paper server log.
            </p>
          </div>
          <form className="login-card login-form" onSubmit={submit}>
            <label className="login-field">
              <span>Setup token</span>
              <input
                type="text"
                required
                autoComplete="off"
                spellCheck={false}
                value={token}
                onChange={(event) => setToken(event.target.value)}
              />
            </label>
            <label className="login-field">
              <span>Name</span>
              <input
                type="text"
                autoComplete="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Ada Lovelace"
              />
            </label>
            <label className="login-field">
              <span>Email</span>
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
              />
            </label>
            <label className="login-field">
              <span>Password</span>
              <input
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="At least 8 characters"
              />
            </label>
            {formError ? <div className="login-error">{formError}</div> : null}
            <button
              type="submit"
              className="login-primary"
              disabled={submitting}
            >
              <KeyRound size={16} strokeWidth={1.8} />
              {submitting ? "Creating account" : "Create administrator"}
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
