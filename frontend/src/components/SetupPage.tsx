import { useState } from "react";
import type { FormEvent } from "react";
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Moon,
  ShieldCheck,
  Sun,
  Terminal,
} from "lucide-react";
import { APIError, setupInstance } from "../lib/api";
import { copyText } from "../lib/copyText";
import { passwordStrength } from "../lib/passwordStrength";

type SetupPageProps = {
  theme?: "light" | "dark";
  onToggleTheme?: () => void;
};

const COMMANDS = {
  docker: 'docker compose logs paper | grep "setup token"',
  host: 'journalctl -u paper | grep "setup token"',
} as const;

const steps = [
  {
    title: "Create the administrator",
    text: "You own this instance and can add people later.",
  },
  {
    title: "Bring in your team",
    text: "Add accounts, or connect Keycloak or any OpenID Connect provider.",
  },
  {
    title: "Start writing",
    text: "Notes, diagrams and optional AI, all on your own server.",
  },
] as const;

/** First run of a local instance: creates the administrator. */
export function SetupPage({ theme = "light", onToggleTheme }: SetupPageProps) {
  const [token, setToken] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [helpOpen, setHelpOpen] = useState(
    () => window.matchMedia?.("(min-width: 860px)").matches ?? true,
  );
  const [where, setWhere] = useState<keyof typeof COMMANDS>("docker");
  const [copied, setCopied] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const strength = passwordStrength(password);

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

  const copyCommand = async () => {
    if (await copyText(COMMANDS[where])) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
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
        <span className="su-grow" />
        {onToggleTheme ? (
          <button
            type="button"
            className="su-theme"
            onClick={onToggleTheme}
            aria-label={
              theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
            }
          >
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        ) : null}
      </header>
      <main className="su-stage">
        <section className="su-intro">
          <span className="su-pill">
            <i /> First run
          </span>
          <h1>Set up Paper</h1>
          <p className="su-lead">
            Create the administrator account for this server. It takes about a
            minute.
          </p>
          <ol className="su-steps">
            {steps.map((step, index) => (
              <li key={step.title} className={index === 0 ? "now" : undefined}>
                <span className="su-n">{index + 1}</span>
                <div>
                  <b>{step.title}</b>
                  <span>{step.text}</span>
                </div>
              </li>
            ))}
          </ol>
          <p className="su-safe">
            <Lock size={14} /> This screen disappears once the first account
            exists.
          </p>
        </section>
        <form className="su-card" onSubmit={submit} aria-labelledby="su-title">
          <h2 id="su-title">Administrator account</h2>
          <p className="su-sub">
            Paper asks for a setup token so that only someone with access to the
            server can claim it.
          </p>
          <div className="su-field">
            <label htmlFor="su-token">Setup token</label>
            <div className="su-input mono">
              <KeyRound size={15} aria-hidden="true" />
              <input
                id="su-token"
                required
                autoComplete="off"
                spellCheck={false}
                placeholder="Paste the token from the log"
                value={token}
                onChange={(event) => setToken(event.target.value)}
              />
            </div>
            <button
              type="button"
              className="su-disc"
              aria-expanded={helpOpen}
              onClick={() => setHelpOpen(!helpOpen)}
            >
              <Terminal size={13} /> Where do I find it?
            </button>
            {helpOpen ? (
              <div className="su-help">
                <div className="su-tabs" role="tablist">
                  {(
                    [
                      ["docker", "Docker"],
                      ["host", "Debian or Proxmox"],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={where === key}
                      className={where === key ? "on" : undefined}
                      onClick={() => setWhere(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="su-code">
                  <code>{COMMANDS[where]}</code>
                  <button
                    type="button"
                    aria-label="Copy command"
                    onClick={() => void copyCommand()}
                  >
                    {copied ? <Check size={15} /> : <Copy size={15} />}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
          <hr className="su-rule" />
          <div className="su-field">
            <label htmlFor="su-name">
              Name <i>(optional)</i>
            </label>
            <div className="su-input">
              <input
                id="su-name"
                autoComplete="name"
                placeholder="Ada Lovelace"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
          </div>
          <div className="su-field">
            <label htmlFor="su-email">Email</label>
            <div className="su-input">
              <input
                id="su-email"
                type="email"
                required
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>
          </div>
          <div className="su-field">
            <label htmlFor="su-password">Password</label>
            <div className="su-input">
              <input
                id="su-password"
                type={showPassword ? "text" : "password"}
                required
                minLength={8}
                autoComplete="new-password"
                placeholder="At least 8 characters"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <button
                type="button"
                className="su-eye"
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
                onClick={() => setShowPassword(!showPassword)}
              >
                {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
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
          {formError ? (
            <div className="su-error" role="alert">
              {formError}
            </div>
          ) : null}
          <button type="submit" className="su-go" disabled={submitting}>
            <ShieldCheck size={16} strokeWidth={1.8} />
            {submitting ? "Creating account" : "Create administrator"}
          </button>
        </form>
      </main>
    </div>
  );
}
