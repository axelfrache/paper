import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { listAuditEvents } from "../lib/api";
import type { AuditEvent } from "../types/auth";
import { adminMessage } from "./adminShared";

/** One sentence for an event, with the actor first and the target as it was named then. */
export function describeEvent(event: AuditEvent): string {
  const actor = event.actorEmail || "Someone";
  const target = event.target || event.targetId;
  switch (event.action) {
    case "user.create":
      return `${actor} created ${target}${
        event.detail === "administrator" ? " as an administrator" : ""
      }`;
    case "user.admin.grant":
      return `${actor} made ${target} an administrator`;
    case "user.admin.revoke":
      return `${actor} removed the administrator role from ${target}`;
    case "user.disable":
      return `${actor} disabled ${target}`;
    case "user.enable":
      return `${actor} enabled ${target}`;
    case "user.password.reset":
      return `${actor} reset the password of ${target}`;
    case "user.delete":
      return `${actor} deleted ${target}`;
    case "settings.registration":
      return `${actor} ${event.detail === "open" ? "opened" : "closed"} sign-up`;
    case "provider.create":
      return `${actor} added the provider ${target}`;
    case "provider.update":
      return `${actor} changed the provider ${target}`;
    case "provider.delete":
      return `${actor} removed the provider ${target}`;
    case "setup.first-admin":
      return `${target} created the first administrator account`;
    case "recover":
      return `${target} was recovered from the ${actor}`;
    default:
      return `${actor}: ${event.action} ${target}`.trim();
  }
}

type AdminActivityPanelProps = {
  setError: (message: string) => void;
};

/** The log of administration actions, newest first. */
export function AdminActivityPanel({ setError }: AdminActivityPanelProps) {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      setEvents(await listAuditEvents());
    } catch (caught) {
      setError(adminMessage(caught, "Could not load the activity."));
    } finally {
      setBusy(false);
      setLoaded(true);
    }
  }, [setError]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <header className="ac-head">
        <div className="ac-grow">
          <h2>Activity</h2>
          <p>Who did what in the administration.</p>
        </div>
        <button
          type="button"
          className="ac-btn"
          disabled={busy}
          onClick={() => void load()}
        >
          <RefreshCw size={14} strokeWidth={1.8} /> Refresh
        </button>
      </header>
      <ul className="ac-table ac-log">
        {!loaded ? <li className="ac-empty">Loading…</li> : null}
        {loaded && events.length === 0 ? (
          <li className="ac-empty">
            Nothing yet. Administration actions appear here.
          </li>
        ) : null}
        {events.map((event) => (
          <li key={event.id} className="ac-log-row">
            <span className="ac-log-text">{describeEvent(event)}</span>
            <time dateTime={event.at}>
              {new Date(event.at).toLocaleString()}
            </time>
          </li>
        ))}
      </ul>
      <footer className="ac-foot">The latest 100 actions are shown.</footer>
    </>
  );
}
