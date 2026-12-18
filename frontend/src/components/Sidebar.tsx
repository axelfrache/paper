import type { ReactNode } from "react";
import { ChartColumn, Clock3, Files, Hash, ListTodo, Network, PanelLeftClose, Plus, Star } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { PointerEvent } from "react";
import type { Note } from "../types/note";
import type { AuthUser } from "../types/auth";
import { AccountMenu } from "./AccountMenu";
import { ShortcutsHelp } from "./ShortcutsDialog";
import { NotificationBell } from "./NotificationBell";

export type ViewKey = "all" | "recent" | "favorites" | "tasks" | "graph" | "insights";

type SidebarProps = {
  foldersSlot?: ReactNode;
  folderSelected?: boolean;
  notes: Note[];
  view: ViewKey;
  activeTags: string[];
  hidden: boolean;
  onViewChange: (view: ViewKey) => void;
  onToggleTag: (tag: string) => void;
  onNew: () => void;
  onToggleCollapse: () => void;
  user: AuthUser;
  authProvider: "local" | "oidc" | "dev";
  onLogout?: () => Promise<void>;
  onInviteAccepted: (noteId: string) => void;
  onInviteCountChange: (count: number) => void;
  onResizeStart: (event: PointerEvent<HTMLDivElement>) => void;
  onResizeBy: (delta: number) => void;
};

const viewDefs: Array<{ key: ViewKey; label: string; icon: LucideIcon }> = [
  { key: "all", label: "All notes", icon: Files },
  { key: "recent", label: "Recent", icon: Clock3 },
  { key: "favorites", label: "Favorites", icon: Star },
  { key: "tasks", label: "Tasks", icon: ListTodo },
  { key: "graph", label: "Graph", icon: Network },
  { key: "insights", label: "Insights", icon: ChartColumn },
];

export function Sidebar({ foldersSlot, folderSelected, notes, view, activeTags, hidden, onViewChange, onToggleTag, onNew, onToggleCollapse, user, authProvider, onLogout, onInviteAccepted, onInviteCountChange, onResizeStart, onResizeBy }: SidebarProps) {
  const tagCounts = tagCountsFor(notes);

  return (
    <aside inert={hidden} onKeyDown={(event) => { if (event.key === "Escape") onToggleCollapse(); }} className={hidden ? "sidebar is-hidden" : "sidebar"}>
      <div className="brand">
        <img className="brand-lockup brand-lockup-light" src="/paper-lockup.svg" alt="Paper" />
        <img className="brand-lockup brand-lockup-dark" src="/paper-lockup-dark.svg" alt="Paper" />
        <NotificationBell onAccepted={onInviteAccepted} onCountChange={onInviteCountChange} />
        <button className="collapse-button" onClick={onToggleCollapse} aria-label="Collapse navigation">
          <PanelLeftClose size={15} strokeWidth={1.9} />
        </button>
      </div>

      <div className="new-note-wrap">
        <button className="new-note-button" onClick={onNew}>
          <Plus size={15} strokeWidth={2.1} />
          <strong>New note</strong>
          <kbd>⌘N</kbd>
        </button>
      </div>

      <nav className="sidebar-nav">
        {viewDefs.map((item) => {
          const active = !folderSelected && view === item.key && activeTags.length === 0;
          const Icon = item.icon;
          return (
            <button
              key={item.key}
              className={active ? "nav-item active" : "nav-item"}
              onClick={() => onViewChange(item.key)}
            >
              <span className="nav-icon">
                <Icon size={14} strokeWidth={1.9} />
              </span>
              <strong>{item.label}</strong>
              <em>{countForView(item.key, notes)}</em>
            </button>
          );
        })}
      </nav>

      {foldersSlot}
      <div className="sidebar-label">Tags</div>
      <div className="tag-nav">
        {tagCounts.map((tag) => (
          <button
            key={tag.name}
            className={activeTags.includes(tag.name) ? "nav-item active" : "nav-item"}
            onClick={() => onToggleTag(tag.name)}
          >
            <span className="nav-icon">
              <Hash size={13} strokeWidth={2} />
            </span>
            <strong>{tag.name}</strong>
            <em>{tag.count}</em>
          </button>
        ))}
      </div>

      <ShortcutsHelp />
      <AccountMenu user={user} provider={authProvider} onLogout={onLogout} />
      <div
        className="column-resize-handle"
        role="separator"
        aria-label="Resize navigation"
        aria-orientation="vertical"
        tabIndex={0}
        onPointerDown={onResizeStart}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            onResizeBy(event.key === "ArrowLeft" ? -10 : 10);
          }
        }}
      />
    </aside>
  );
}

function countForView(view: ViewKey, notes: Note[]) {
  if (view === "recent") {
    return Math.min(5, notes.length);
  }
  if (view === "favorites") {
    return notes.filter((note) => note.favorite).length;
  }
  if (view === "tasks") {
    return notes.filter((note) => hasTask(note.content)).length;
  }
  return notes.length;
}

function tagCountsFor(notes: Note[]) {
  const counts = new Map<string, number>();
  for (const note of notes) {
    for (const tag of note.tags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, count]) => ({ name, count }));
}

function hasTask(content: string) {
  return /☐|\b(todo|buy|call|book|fix|send|write|ask|get|need)\b/i.test(content);
}
