import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, Check, Copy, KeyRound, Moon, Sun } from "lucide-react";
import { APIError, loginWithPassword, registerWithPassword } from "../lib/api";
import type { AuthConfig } from "../types/auth";

type LoginPageProps = {
  config: AuthConfig;
  theme: "light" | "dark";
  error: boolean;
  onToggleTheme: () => void;
};

const REPOSITORY = "https://github.com/axelfrache/paper";
const SIGN_IN_URL = "/api/auth/login";

const installs = [
  {
    id: "docker",
    label: "Docker Compose",
    code: `git clone ${REPOSITORY}\ncd paper\ncp .env.example .env\ndocker compose up -d --build`,
    note: "Starts Paper and PostgreSQL with persistent volumes. Open localhost:5173, health check on /api/health.",
  },
  {
    id: "binary",
    label: "Standalone binary",
    code: `git clone ${REPOSITORY}\ncd paper\n./scripts/build-standalone.sh\n./backend/bin/paper`,
    note: "Builds the frontend into a single Go binary. Point DATABASE_URL at your PostgreSQL; Node.js and pnpm are only needed to build.",
  },
] as const;

const features = [
  {
    image: "organize",
    title: "Write and organize",
    text: "Markdown that looks like the final page. Folders, tags, search, image uploads and undo.",
    alt: "The Paper notes list with folders and tags next to a note",
  },
  {
    image: "diagram",
    title: "Draw inside your notes",
    text: "Flat and isometric diagrams that stay editable, or generate one from a description.",
    alt: "An isometric infrastructure diagram embedded in a note",
  },
  {
    image: "assistant",
    title: "Ask Paper",
    text: "Summarize, extract tasks or rewrite a note, a selection or your whole library. Optional, and every change can be undone.",
    alt: "The Ask Paper assistant answering a question about a note",
  },
] as const;

const specs = [
  ["Auth", "Local accounts or OIDC (Keycloak, Authentik…)"],
  ["AI", "Off by default · Ollama or any OpenAI-compatible API"],
  ["Storage", "Filesystem or S3"],
  ["Install", "PWA on desktop and mobile"],
] as const;

export function LoginPage({
  config,
  theme,
  error,
  onToggleTheme,
}: LoginPageProps) {
  const isLocal = config.provider === "local";
  const [localForm, setLocalForm] = useState(false);

  if (isLocal && localForm) {
    return (
      <div className="login-page">
        <header className="login-header">
          <button
            type="button"
            className="login-back"
            onClick={() => setLocalForm(false)}
          >
            <ArrowLeft size={15} />
            Back
          </button>
          <ThemeToggle theme={theme} onToggle={onToggleTheme} />
        </header>
        <main className="login-main">
          <LocalLogin registrationEnabled={config.registrationEnabled} />
        </main>
      </div>
    );
  }

  const signIn = isLocal
    ? { onClick: () => setLocalForm(true) }
    : { href: SIGN_IN_URL };

  return (
    <div className="landing">
      <div className="landing-inner">
        <header className="landing-header">
          <img
            className="landing-logo"
            src={
              theme === "dark" ? "/paper-lockup-dark.svg" : "/paper-lockup.svg"
            }
            alt="Paper"
          />
          <nav>
            <a href="#self-host">Self-host</a>
            <a href={REPOSITORY}>GitHub</a>
            <ThemeToggle theme={theme} onToggle={onToggleTheme} />
            <SignInLink className="landing-button small" {...signIn}>
              Sign in
            </SignInLink>
          </nav>
        </header>

        <section className="landing-hero">
          <span className="landing-pill">Self-hosted · MIT licensed</span>
          <h1>Notes and diagrams, on your own server.</h1>
          <p>
            A WYSIWYG Markdown editor with editable diagrams and optional AI
            assistance. Runs on your hardware, with your database.
          </p>
          {error ? (
            <div className="login-error" role="alert">
              Authentication could not be completed. Try again.
            </div>
          ) : null}
          <div className="landing-actions">
            <SignInLink className="landing-button" {...signIn}>
              Open Paper
            </SignInLink>
            <a className="landing-button secondary" href="#self-host">
              Host it yourself
            </a>
          </div>
        </section>

        <figure className="landing-shot">
          <HeroMedia theme={theme} />
        </figure>

        <section className="landing-features">
          {features.map((feature) => (
            <article key={feature.image}>
              <div className="landing-feature-shot">
                <Screenshot
                  name={feature.image}
                  theme={theme}
                  alt={feature.alt}
                />
              </div>
              <h2>{feature.title}</h2>
              <p>{feature.text}</p>
            </article>
          ))}
        </section>

        <section id="self-host" className="landing-selfhost">
          <div className="landing-selfhost-copy">
            <h2>Runs wherever you do.</h2>
            <p>
              One Go binary with the frontend embedded, backed by PostgreSQL.
              Store images on disk or any S3-compatible service.
            </p>
            <dl>
              {specs.map(([term, value]) => (
                <div key={term}>
                  <dt>{term}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </div>
          <InstallSnippets />
        </section>

        <footer className="landing-footer">
          <span>MIT · © 2026 Axel Frache</span>
          <a href={REPOSITORY}>GitHub</a>
          <SignInLink className="landing-footer-link" {...signIn}>
            Sign in
          </SignInLink>
        </footer>
      </div>
    </div>
  );
}

function SignInLink({
  className,
  href,
  onClick,
  children,
}: {
  className: string;
  href?: string;
  onClick?: () => void;
  children: string;
}) {
  if (onClick)
    return (
      <button type="button" className={className} onClick={onClick}>
        {children}
      </button>
    );
  return (
    <a className={className} href={href}>
      {children}
    </a>
  );
}

function ThemeToggle({
  theme,
  onToggle,
}: {
  theme: "light" | "dark";
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className="landing-theme"
      onClick={onToggle}
      aria-label={
        theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
      }
    >
      {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
    </button>
  );
}

function Screenshot({
  name,
  theme,
  alt,
}: {
  name: string;
  theme: "light" | "dark";
  alt: string;
}) {
  return (
    <img
      src={`/landing/${name}-${theme}.webp`}
      alt={alt}
      loading="lazy"
      decoding="async"
    />
  );
}

function usePrefersReducedMotion() {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(
    () => window.matchMedia?.(query).matches ?? false,
  );
  useEffect(() => {
    const media = window.matchMedia?.(query);
    if (!media) return;
    const update = () => setReduced(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return reduced;
}

function HeroMedia({ theme }: { theme: "light" | "dark" }) {
  const reduced = usePrefersReducedMotion();
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    element.muted = true;
    void element.play?.()?.catch(() => {});
  }, [theme, reduced]);
  const alt =
    "Paper in use: writing a note, moving a node in a diagram and asking Paper about the note";
  if (reduced)
    return (
      <img src={`/landing/editor-${theme}.webp`} alt={alt} decoding="async" />
    );
  return (
    <video
      key={theme}
      ref={video}
      autoPlay
      muted
      loop
      playsInline
      preload="auto"
      poster={`/landing/editor-${theme}.webp`}
      aria-label={alt}
    >
      <source src={`/landing/hero-${theme}.mp4`} type="video/mp4" />
    </video>
  );
}

function InstallSnippets() {
  const [tab, setTab] = useState<(typeof installs)[number]["id"]>("docker");
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const current = installs.find((item) => item.id === tab) ?? installs[0];
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(current.code);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="landing-terminal">
      <div className="landing-terminal-bar" role="tablist">
        {installs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={item.id === tab}
            onClick={() => {
              setTab(item.id);
              setCopied(false);
            }}
          >
            {item.label}
          </button>
        ))}
        <button
          type="button"
          className="landing-copy"
          onClick={() => void copy()}
          aria-label="Copy commands"
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
          <span className="landing-copy-label">
            {copied ? "Copied" : "Copy"}
          </span>
        </button>
      </div>
      <div className="landing-terminal-body">
        <pre>{current.code}</pre>
        <p>{current.note}</p>
      </div>
    </div>
  );
}

function LocalLogin({ registrationEnabled }: { registrationEnabled: boolean }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const registering = mode === "register";

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) {
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      const result = registering
        ? await registerWithPassword(email, name, password)
        : await loginWithPassword(email, password);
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

  const switchMode = (next: "login" | "register") => {
    setMode(next);
    setFormError(null);
    setPassword("");
  };

  return (
    <section className="login-panel">
      <div className="login-copy">
        <h1>{registering ? "Create your account" : "Welcome back"}</h1>
        <p>
          {registering
            ? "Set up your Paper account."
            : "Sign in to open your notes."}
        </p>
      </div>

      <form className="login-card login-form" onSubmit={handleSubmit}>
        {registering ? (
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
        ) : null}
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
            autoComplete={registering ? "new-password" : "current-password"}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="••••••••"
          />
        </label>

        {formError ? <div className="login-error">{formError}</div> : null}

        <button type="submit" className="login-primary" disabled={submitting}>
          <KeyRound size={16} strokeWidth={1.8} />
          {registering
            ? submitting
              ? "Creating account"
              : "Create account"
            : submitting
              ? "Signing in"
              : "Sign in"}
        </button>
      </form>

      {registrationEnabled ? (
        <div className="login-switch">
          {registering ? (
            <>
              <span>Already have an account?</span>
              <button type="button" onClick={() => switchMode("login")}>
                Sign in
              </button>
            </>
          ) : (
            <>
              <span>New to Paper?</span>
              <button type="button" onClick={() => switchMode("register")}>
                Create an account
              </button>
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
