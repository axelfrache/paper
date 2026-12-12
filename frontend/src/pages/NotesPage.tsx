import { useMobileViewport } from "../lib/useMobileViewport";
import { useBackLayer } from "../lib/useBackLayer";
import { AutosaveQueue, type SaveState } from "../lib/autosave";
import {
  applyOutbox,
  cacheFolders,
  cacheNotes,
  conflictTitle,
  isNetworkError,
  newNoteId,
  loadWithCache,
  readCachedFolders,
  readCachedNotes,
  readCreates,
  refreshCachedNote,
  readOutbox,
  reconcile,
  writeCreates,
  writeOutbox,
  localNote,
  type Creates,
  type Outbox,
} from "../lib/offline";
import { prepareNavigation, registerDraftGuard } from "../lib/pwa";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { LiveNote, type LivePeer } from "../lib/live";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { AlignLeft, ListTodo, MessageCircleQuestion, Plus, Star } from "lucide-react";
import { CommandPalette, type PaletteAction, type PaletteMode } from "../components/CommandPalette";
import { NotesColumn } from "../components/NotesColumn";
import { GraphView } from "../components/GraphView";
import { InsightsView } from "../components/InsightsView";
import { Sidebar, type ViewKey } from "../components/Sidebar";
import { FolderNav } from "../components/FolderNav";
import { FolderDialog, folderColors, type FolderDialogState } from "../components/FolderDialog";
import { ShareDialog } from "../components/ShareDialog";
import { listFolders, saveFolder, deleteFolder, moveNotes, listMessages, postMessage } from "../lib/api";
import { NoteDiscussion } from "../components/NoteDiscussion";
import type { Folder, NoteMessage, NoteMove } from "../types/note";
import { Folder as FolderIcon, ChevronDown } from "lucide-react";
import { clearThreads } from "../lib/chatStorage";
import { AssistantPanel } from "../components/AssistantPanel";
import { usePaperChat } from "../lib/usePaperChat";
import {
  chatActions,
  chatPatch,
  type ChatContext,
  type ChatTurn,
} from "../lib/paperChat";
import { getSelectionRange } from "../lib/markdown/dom";
import { selectedText } from "../lib/markdown/edit";
import { Toast } from "../components/Toast";
import { NoteEditor } from "../features/NoteEditor";
import {
  APIError,
  createNote,
  deleteNote,
  listNotes,
  restoreNote,
  searchNotes,
  updateNote,
  uploadNoteImage,
} from "../lib/api";
import {
  recordDraft,
  historyLimit,
  type NoteHistory,
} from "../lib/noteHistory";
import { matchesFilter } from "../lib/notesFilter";
import { useShortcuts } from "../lib/useShortcuts";
import { canEditNote, ownsNote, type AIAction, type Note, type NoteDraft } from "../types/note";
import type { AuthUser } from "../types/auth";

type Theme = "light" | "dark";
type MobilePane = "notes" | "editor";
type ResizableColumn = "navigation" | "notes";

type DeletedNotesAction = {
  notes: Note[];
  index: number;
};

type TitleFocusRequest = {
  noteId: string;
  token: number;
};

type ContentFocusRequest = {
  noteId: string;
  token: number;
};

const emptyDraft: NoteDraft = {
  title: "",
  content: "",
  tags: [],
  favorite: false,
};

export function NotesPage({
  user,
  aiEnabled,
  authProvider,
  onLogout,
}: {
  user: AuthUser;
  aiEnabled: boolean;
  authProvider: "local" | "oidc" | "dev";
  onLogout: () => Promise<void>;
}) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  // undefined = all folders, null = unfiled.
  const [folderScope, setFolderScope] = useState<string | null | undefined>(undefined);
  const [folderDialog, setFolderDialog] = useState<FolderDialogState | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [discussionOpen, setDiscussionOpen] = useState(false);
  const [messages, setMessages] = useState<NoteMessage[]>([]);
  const [moveUndo, setMoveUndo] = useState<NoteMove[] | null>(null);
  const [deleteUndo, setDeleteUndo] = useState<DeletedNotesAction | null>(null);
  const [moving, setMoving] = useState(false);
  const folderBusy = useRef(false);
  const sortedFolders = useMemo(() => [...folders].sort((a,b) => a.name.localeCompare(b.name)), [folders]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [view, setView] = useState<ViewKey>("all");
  const [activeTags, setActiveTags] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [matchIds, setMatchIds] = useState<Set<string> | null>(null);
  const [tagDraft, setTagDraft] = useState("");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteMode, setPaletteMode] = useState<PaletteMode>("search");
  const [theme, setTheme] = useState<Theme>(() => initialTheme());
  const [sidebarHidden, setSidebarHidden] = useState(() => matchesCompactNavigation());
  useBackLayer(!sidebarHidden && matchesCompactNavigation(), () => setSidebarHidden(true));
  const [navPinned, setNavPinned] = useState(false);
  const [listHidden, setListHidden] = useState(false);
  const [mobilePane, setMobilePane] = useState<MobilePane>("notes");
  useMobileViewport();
  useBackLayer(mobilePane === "editor" && window.innerWidth <= 900, () =>
    setMobilePane("notes"),
  );

  const [navigationWidth, setNavigationWidth] = useState(() =>
    initialColumnWidth("navigation"),
  );
  const [notesWidth, setNotesWidth] = useState(() =>
    initialColumnWidth("notes"),
  );
  const chat = usePaperChat(notes, user.id);
  const [titleFocusRequest, setTitleFocusRequest] =
    useState<TitleFocusRequest | null>(null);
  const [contentFocusRequest, setContentFocusRequest] =
    useState<ContentFocusRequest | null>(null);
  const [noteCardFocusRequest, setNoteCardFocusRequest] = useState(0);
  const [toast, setToast] = useState("");
  const [inviteCount, setInviteCount] = useState(0);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [online, setOnline] = useState(navigator.onLine);
  // Version of each note a pending draft was edited from, mirrored to disk with the draft.
  const baseVersions = useRef(new Map<string, string>());
  // The note content at that version, so an edit can be merged with newer server changes.
  const baseDrafts = useRef(new Map<string, NoteDraft>());
  // Last content known to match the server, used as the base of the next offline edit.
  const syncedDrafts = useRef(new Map<string, NoteDraft>());
  // The server's updatedAt for that content. Local edits change note.updatedAt
  // on the client, so only this one can be compared with the server later.
  const syncedVersions = useRef(new Map<string, string>());
  const markSynced = (note: Note) => {
    syncedDrafts.current.set(note.id, toDraft(note));
    syncedVersions.current.set(note.id, note.updatedAt);
  };
  // Drafts replayed after an offline period are sent with the version they were
  // edited from, so the server refuses them if the note moved in the meantime.
  const replayVersions = useRef(new Map<string, string>());
  // Notes created on this device that the server has not confirmed yet: saving
  // one creates it (the id is client-generated, so retries are safe).
  const pendingCreates = useRef(
    new Map<string, Creates[string]>(),
  );
  const [saveQueue] = useState(
    () =>
      new AutosaveQueue<NoteDraft>(
        async (id, draft) => {
          const create = pendingCreates.current.get(id);
          if (create) {
            const created = await createNote({
              ...draft,
              id,
              folderId: create.folderId,
            });
            pendingCreates.current.delete(id);
            markSynced(created);
            void refreshCachedNote(user.id, created);
            setNotes((current) =>
              current.map((note) =>
                note.id === id
                  ? {
                      ...note,
                      createdAt: created.createdAt,
                      updatedAt: created.updatedAt,
                    }
                  : note,
              ),
            );
            return created;
          }
          const expected = replayVersions.current.get(id);
          try {
            const saved = await updateNote(id, draft, expected);
            replayVersions.current.delete(id);
            markSynced(saved);
            void refreshCachedNote(user.id, saved);
            return saved;
          } catch (error) {
            if (!(error instanceof APIError) || error.status !== 409)
              throw error;
            // Changed elsewhere since the offline edit: keep the edit as a copy.
            replayVersions.current.delete(id);
            const copy = await createNote({
              ...draft,
              id: newNoteId(),
              title: conflictTitle(draft.title),
            });
            const fresh = await listNotes();
            setNotes([copy, ...fresh]);
            flash("Another device changed a note: your offline edits were kept as a copy");
          }
        },
        setSaveState,
        420,
        (pending) => {
          const outbox: Outbox = {};
          for (const [id, draft] of pending) {
            const baseUpdatedAt = baseVersions.current.get(id);
            if (baseUpdatedAt)
              outbox[id] = {
                draft,
                baseUpdatedAt,
                base: baseDrafts.current.get(id),
              };
          }
          for (const id of [...baseVersions.current.keys()])
            if (!pending.has(id)) {
              baseVersions.current.delete(id);
              baseDrafts.current.delete(id);
            }
          void writeOutbox(user.id, outbox);
          const creates: Creates = {};
          for (const [id, create] of pendingCreates.current)
            creates[id] = { ...create, draft: pending.get(id) ?? create.draft };
          void writeCreates(user.id, creates);
        },
      ),
  );
  useEffect(() => registerDraftGuard(() => saveQueue.flush(), () => saveQueue.dirty), [saveQueue]);
  // Keeps edits made from an outdated copy as a separate note instead of overwriting the server.
  const saveConflictCopies = useCallback(
    async (conflicts: { noteId: string; draft: NoteDraft }[]) => {
      const copies: Note[] = [];
      for (const { noteId, draft } of conflicts) {
        saveQueue.discard(noteId);
        copies.push(
          await createNote({
            ...draft,
            id: newNoteId(),
            title: conflictTitle(draft.title),
          }),
        );
      }
      return copies;
    },
    [saveQueue],
  );
  // A note the server never saw is dropped locally; others are deleted on the server.
  const deleteNoteEverywhere = useCallback(
    async (id: string) => {
      if (pendingCreates.current.delete(id)) {
        saveQueue.discard(id);
        return;
      }
      await deleteNote(id);
    },
    [saveQueue],
  );
  useEffect(() => {
    const syncBack = async () => {
      const pending = saveQueue.pendingEntries;
      const outbox: Outbox = {};
      for (const [id, draft] of pending) {
        const baseUpdatedAt = baseVersions.current.get(id);
        if (baseUpdatedAt)
          outbox[id] = {
            draft,
            baseUpdatedAt,
            base: baseDrafts.current.get(id),
          };
      }
      if (Object.keys(outbox).length > 0) {
        try {
          const server = await listNotes();
          const result = reconcile(server, outbox);
          for (const note of server)
            markSynced(note);
          for (const [id, entry] of Object.entries(result.replay)) {
            replayVersions.current.set(id, entry.baseUpdatedAt);
            if (result.merged.includes(id)) {
              baseVersions.current.set(id, entry.baseUpdatedAt);
              if (entry.base) baseDrafts.current.set(id, entry.base);
              saveQueue.schedule(id, entry.draft);
            }
          }
          const copies = await saveConflictCopies(result.conflicts);
          if (copies.length > 0 || result.merged.length > 0) {
            setNotes([...copies, ...result.notes]);
            flash(
              copies.length > 0
                ? "Another device changed a note: your edits were kept as a copy"
                : "Changes from another device were merged into your notes",
            );
          }
        } catch (error) {
          if (isNetworkError(error)) return;
        }
      }
      void saveQueue.flush().catch(() => {});
    };
    const change = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine) void syncBack();
    };
    // The browser may report being online while the server is unreachable, so
    // failed saves are retried on their own.
    const retry = window.setInterval(() => {
      if (navigator.onLine && saveQueue.hasFailed) void syncBack();
    }, 15_000);
    window.addEventListener("online", change); window.addEventListener("offline", change);
    return () => {
      window.clearInterval(retry);
      window.removeEventListener("online", change);
      window.removeEventListener("offline", change);
    };
  }, [saveQueue, saveConflictCopies]);
  const toastTimer = useRef<number | null>(null);
  const deleteUndoTimer = useRef<number | null>(null);
  const editorLineRef = useRef<number | null>(null);
  const lastSelectedIdRef = useRef<string | null>(null);
  const historyRef = useRef(new Map<string, NoteHistory>());
  const deletedHistoryRef = useRef<{
    undo: DeletedNotesAction[];
    redo: DeletedNotesAction[];
  }>({ undo: [], redo: [] });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("paper.theme", theme);
    } catch {
      // Ignore storage failures, the active document theme still updates.
    }
  }, [theme]);

  useEffect(() => {
    const query = window.matchMedia?.("(max-width: 1100px)");
    if (!query) {
      return;
    }
    const handleChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        setSidebarHidden(true);
      }
    };
    query.addEventListener("change", handleChange);
    return () => query.removeEventListener("change", handleChange);
  }, []);

  useEffect(() => {
    for (const history of historyRef.current.values()) history.group = undefined;
  }, [activeId]);

  useEffect(() => {
    if (activeId && !navPinned && !matchesCompactNavigation()) {
      setSidebarHidden(true);
    }
  }, [activeId, navPinned]);

  useEffect(() => {
    const load = async () => {
      const [loadedNotes, loadedFolders] = await Promise.all([
        loadWithCache(listNotes, () => readCachedNotes(user.id), (value) => cacheNotes(user.id, value)),
        loadWithCache(listFolders, () => readCachedFolders(user.id), (value) => cacheFolders(user.id, value)),
      ]);
      const outbox = await readOutbox(user.id);
      for (const note of loadedNotes.value)
        markSynced(note);
      let nextNotes: Note[];
      if (loadedNotes.fromCache) {
        // Offline: show the cache with unsent edits on top. They are checked on reconnection.
        nextNotes = applyOutbox(loadedNotes.value, outbox);
        for (const [id, entry] of Object.entries(outbox)) {
          baseVersions.current.set(id, entry.baseUpdatedAt);
          if (entry.base) baseDrafts.current.set(id, entry.base);
          saveQueue.schedule(id, entry.draft);
        }
      } else {
        const result = reconcile(loadedNotes.value, outbox);
        for (const [id, entry] of Object.entries(result.replay)) {
          baseVersions.current.set(id, entry.baseUpdatedAt);
          if (entry.base) baseDrafts.current.set(id, entry.base);
          replayVersions.current.set(id, entry.baseUpdatedAt);
          saveQueue.schedule(id, entry.draft);
        }
        const copies = await saveConflictCopies(result.conflicts);
        if (result.conflicts.length > 0) {
          flash("Another device changed a note: your offline edits were kept as a copy");
          void writeOutbox(user.id, result.replay);
        } else if (result.merged.length > 0) {
          flash("Changes from another device were merged into your notes");
        }
        nextNotes = [...copies, ...result.notes];
      }
      // Notes created offline and not yet confirmed by the server.
      const creates = await readCreates(user.id);
      for (const [id, create] of Object.entries(creates)) {
        pendingCreates.current.set(id, create);
        saveQueue.schedule(id, create.draft);
        if (!nextNotes.some((note) => note.id === id))
          nextNotes = [localNote(id, create), ...nextNotes];
      }
      setFolders(loadedFolders.value);
      setNotes(nextNotes);
      const savedId = readLastActiveNoteId();
      const initial = nextNotes.find((note) => note.id === savedId) ?? nextNotes[0] ?? null;
      setActiveId(initial?.id ?? null);
      setSelectedIds(initial ? [initial.id] : []);
      lastSelectedIdRef.current = initial?.id ?? null;
      if (initial && !matchesMobileLayout()) {
        setContentFocusRequest({ noteId: initial.id, token: 1 });
      }
    };
    void load().catch(() => flash("Could not load notes"));
  }, []);

  useEffect(() => {
    if (!activeId) {
      return;
    }
    try {
      localStorage.setItem("paper.lastActiveNoteId", activeId);
    } catch {
      // Ignore storage failures, the active note still loads for this session.
    }
  }, [activeId]);

  useEffect(() => {
    return () => {
      saveQueue.dispose();
      if (toastTimer.current) {
        window.clearTimeout(toastTimer.current);
      }
      if (deleteUndoTimer.current) {
        window.clearTimeout(deleteUndoTimer.current);
      }
    };
  }, []);

  const activeNote = useMemo(
    () => notes.find((note) => note.id === activeId) ?? null,
    [notes, activeId],
  );

  const visibleNotes = useMemo(() => {
    let pool = [...notes].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    if (folderScope !== undefined) pool = pool.filter((note) => (note.folderId ?? null) === folderScope);
    if (matchIds) {
      pool = pool.filter((note) => matchIds.has(note.id));
    }
    if (view === "favorites") {
      pool = pool.filter((note) => note.favorite);
    } else if (view === "tasks") {
      pool = pool.filter((note) => hasTask(note.content));
    } else if (view === "recent") {
      pool = pool.slice(0, 5);
    }
    return pool;
  }, [notes, view, matchIds, folderScope]);

  const notesRef = useRef(notes);
  notesRef.current = notes;
  const searchSeq = useRef(0);

  useEffect(() => {
    const seq = ++searchSeq.current;
    const trimmed = query.trim();
    if (!trimmed && activeTags.length === 0) {
      setMatchIds(null);
      return;
    }
    const handle = window.setTimeout(() => {
      void searchNotes(trimmed, activeTags)
        .then((results) => {
          if (seq === searchSeq.current) {
            setMatchIds(new Set(results.map((note) => note.id)));
          }
        })
        .catch(() => {
          if (seq === searchSeq.current) {
            const filtered = notesRef.current.filter((note) => matchesFilter(note, { query: trimmed, tags: activeTags }));
            setMatchIds(new Set(filtered.map((note) => note.id)));
          }
        });
    }, 200);
    return () => window.clearTimeout(handle);
  }, [query, activeTags]);

  const flash = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) {
      window.clearTimeout(toastTimer.current);
    }
    toastTimer.current = window.setTimeout(() => setToast(""), 1900);
  }, []);

  const armDeleteUndo = useCallback((action: DeletedNotesAction) => {
    setDeleteUndo(action);
    if (deleteUndoTimer.current) {
      window.clearTimeout(deleteUndoTimer.current);
    }
    deleteUndoTimer.current = window.setTimeout(() => setDeleteUndo(null), 8000);
  }, []);

  useEffect(() => {
    if (!moveUndo) return;
    const timer = window.setTimeout(() => setMoveUndo(null), 8000);
    return () => window.clearTimeout(timer);
  }, [moveUndo]);

  const setColumnWidth = useCallback((column: ResizableColumn, width: number) => {
    const next = clampColumnWidth(column, width);
    if (column === "navigation") {
      setNavigationWidth(next);
    } else {
      setNotesWidth(next);
    }
    try {
      localStorage.setItem(`paper.${column}Width`, String(next));
    } catch {}
  }, []);

  const startColumnResize = useCallback(
    (column: ResizableColumn, event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || matchesCompactNavigation()) {
        return;
      }
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = event.currentTarget.parentElement?.getBoundingClientRect().width ?? 0;
      const previousCursor = document.body.style.cursor;
      const previousSelection = document.body.style.userSelect;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      const move = (moveEvent: PointerEvent) => {
        setColumnWidth(column, startWidth + moveEvent.clientX - startX);
      };
      const stop = () => {
        document.body.style.cursor = previousCursor;
        document.body.style.userSelect = previousSelection;
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", stop);
        window.removeEventListener("pointercancel", stop);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", stop, { once: true });
      window.addEventListener("pointercancel", stop, { once: true });
    },
    [setColumnWidth],
  );

  const closeCompactSidebar = useCallback(() => {
    if (matchesCompactNavigation()) {
      setSidebarHidden(true);
    }
  }, []);

  const persist = useCallback((note: Note) => {
    if (!pendingCreates.current.has(note.id) && !baseVersions.current.has(note.id)) {
      baseVersions.current.set(
        note.id,
        syncedVersions.current.get(note.id) ?? note.updatedAt,
      );
      const base = syncedDrafts.current.get(note.id);
      if (base) baseDrafts.current.set(note.id, base);
    }
    saveQueue.schedule(note.id, toDraft(note));
  }, [saveQueue]);

  const pushUndo = useCallback((note: Note, next: Note) => {
    const history = historyRef.current.get(note.id) ?? { undo: [], redo: [] };
    recordDraft(history, toDraft(note), toDraft(next));
    historyRef.current.set(note.id, history);
    deletedHistoryRef.current.redo = [];
  }, []);

  const liveRef = useRef<{ id: string; session: LiveNote } | null>(null);
  const [peers, setPeers] = useState<LivePeer[]>([]);
  // Messages may arrive both from the socket and as the answer to our own post.
  const addMessage = useCallback((message: NoteMessage) => {
    setMessages((current) => (current.some((item) => item.id === message.id) ? current : [...current, message]));
  }, []);

  const patchNote = useCallback(
    (id: string, fields: Partial<Note>) => {
      const current = notesRef.current.find((note) => note.id === id);
      if (!current || !canEditNote(current)) return;
      const next = { ...current, ...fields, updatedAt: new Date().toISOString() };
      if (sameDraft(toDraft(current), toDraft(next))) return;
      pushUndo(current, next);
      notesRef.current = notesRef.current.map((note) => note.id === id ? next : note);
      setNotes(notesRef.current);
      persist(next);
      if (liveRef.current?.id === id) liveRef.current.session.setText({ title: next.title, content: next.content });
    },
    [persist, pushUndo],
  );
  const patchActive = useCallback(
    (fields: Partial<Note>) => {
      if (activeNote) patchNote(activeNote.id, fields);
    },
    [activeNote, patchNote],
  );

  // Only notes other people can open go live, so solo notes cost no socket or database writes.
  const liveNoteId = activeNote && (activeNote.shared || !ownsNote(activeNote)) ? activeNote.id : null;
  useEffect(() => {
    if (!liveNoteId) return;
    const note = notesRef.current.find((item) => item.id === liveNoteId);
    if (!note) return;
    const session = new LiveNote({
      noteId: liveNoteId,
      user: { id: user.id, name: user.name || user.email },
      text: { title: note.title, content: note.content },
      onText: (text) => {
        const current = notesRef.current.find((item) => item.id === liveNoteId);
        if (!current) return;
        const next = { ...current, ...text, updatedAt: new Date().toISOString() };
        notesRef.current = notesRef.current.map((item) => (item.id === liveNoteId ? next : item));
        // Render now: the editor must see remote text before the next keystroke is diffed against it.
        flushSync(() => setNotes(notesRef.current));
        // Editors also save merged remote text: saves can land out of order, and this way
        // every editor's last save holds the converged note, so the stored content never loses an edit.
        if (canEditNote(next)) persist(next);
      },
      onPeers: setPeers,
      onMessage: addMessage,
      // Every (re)sync reloads the thread, so messages sent while offline are not missed.
      onStatus: (status) => {
        if (status === "live") listMessages(liveNoteId).then(setMessages, () => undefined);
      },
    });
    liveRef.current = { id: liveNoteId, session };
    return () => {
      session.destroy();
      liveRef.current = null;
      setPeers([]);
      setMessages([]);
    };
  }, [liveNoteId, user.id, user.name, user.email, persist, addMessage]);

  const restoreActiveDraft = useCallback(
    (draft: NoteDraft) => {
      if (!activeNote) {
        return;
      }
      const nextNote = { ...activeNote, ...draft, updatedAt: new Date().toISOString() };
      setNotes((current) => current.map((note) => (note.id === nextNote.id ? nextNote : note)));
      persist(nextNote);
    },
    [activeNote, persist],
  );

  const undoDeletedNotes = useCallback(async () => {
    const action = deletedHistoryRef.current.undo.pop();
    if (!action) {
      return false;
    }
    setDeleteUndo(null);
    if (deleteUndoTimer.current) {
      window.clearTimeout(deleteUndoTimer.current);
    }
    try {
      const restored = await Promise.all(action.notes.map((note) => restoreNote(note.id)));
      setNotes((current) => {
        const next = [...current];
        next.splice(Math.min(action.index, next.length), 0, ...restored);
        return next;
      });
      setActiveId(restored[0]?.id ?? null);
      setSelectedIds(restored.map((note) => note.id));
      lastSelectedIdRef.current = restored[0]?.id ?? null;
      deletedHistoryRef.current.redo.push({ notes: restored, index: action.index });
      flash(restored.length === 1 ? "Note restored" : `${restored.length} notes restored`);
      return true;
    } catch {
      deletedHistoryRef.current.undo.push(action);
      flash(action.notes.length === 1 ? "Could not restore note" : "Could not restore notes");
      return true;
    }
  }, [flash]);

  const redoDeletedNotes = useCallback(async () => {
    const action = deletedHistoryRef.current.redo.pop();
    if (!action) {
      return false;
    }
    try {
      const ids = action.notes.map((note) => note.id);
      await Promise.all(ids.map((id) => deleteNoteEverywhere(id)));
      const deleted = new Set(ids);
      for (const id of ids) {
        historyRef.current.delete(id);
        saveQueue.discard(id);
      }
      setNotes((current) => current.filter((note) => !deleted.has(note.id)));
      setSelectedIds([]);
      setActiveId((current) =>
        current && !deleted.has(current) ? current : null,
      );
      lastSelectedIdRef.current = null;
      deletedHistoryRef.current.undo.push(action);
      flash(ids.length === 1 ? "Note deleted" : `${ids.length} notes deleted`);
      return true;
    } catch {
      deletedHistoryRef.current.redo.push(action);
      flash(action.notes.length === 1 ? "Could not delete note" : "Could not delete notes");
      return true;
    }
  }, [flash]);

  const editorFocused = () =>
    document.activeElement instanceof HTMLElement && Boolean(document.activeElement.closest(".editor-shell"));

  const undoNoteContent = useCallback(() => {
    if (!activeNote) {
      return;
    }
    // A live note undoes only this user's own edits, never a collaborator's.
    if (liveRef.current?.id === activeNote.id) {
      if (!liveRef.current.session.undo()) flash("Nothing to undo");
      return;
    }
    const history = historyRef.current.get(activeNote.id);
    if (history) history.group = undefined;
    const previous = history?.undo.pop();
    if (!history || !previous) {
      flash("Nothing to undo");
      return;
    }
    history.redo.push(toDraft(activeNote));
    historyRef.current.set(activeNote.id, history);
    restoreActiveDraft(previous);
  }, [activeNote, flash, restoreActiveDraft]);

  const redoNoteContent = useCallback(() => {
    if (!activeNote) {
      return;
    }
    if (liveRef.current?.id === activeNote.id) {
      if (!liveRef.current.session.redo()) flash("Nothing to redo");
      return;
    }
    const history = historyRef.current.get(activeNote.id);
    if (history) history.group = undefined;
    const next = history?.redo.pop();
    if (!history || !next) {
      flash("Nothing to redo");
      return;
    }
    history.undo.push(toDraft(activeNote));
    if (history.undo.length > historyLimit) {
      history.undo.shift();
    }
    historyRef.current.set(activeNote.id, history);
    restoreActiveDraft(next);
  }, [activeNote, flash, restoreActiveDraft]);

  const undoActive = useCallback(async () => {
    if (!editorFocused() && (await undoDeletedNotes())) {
      return;
    }
    undoNoteContent();
  }, [undoDeletedNotes, undoNoteContent]);

  const redoActive = useCallback(async () => {
    if (!editorFocused() && (await redoDeletedNotes())) {
      return;
    }
    redoNoteContent();
  }, [redoDeletedNotes, redoNoteContent]);

  const handleNew = useCallback(async () => {
    try {
      const id = newNoteId();
      const folderId = folderScope ?? null;
      let note: Note;
      try {
        if (!navigator.onLine) throw new TypeError("offline");
        note = await createNote({ ...emptyDraft, id, folderId });
      } catch (error) {
        if (!isNetworkError(error)) throw error;
        // Offline: create it here and let the autosave queue send it later.
        const create = {
          folderId,
          createdAt: new Date().toISOString(),
          draft: { ...emptyDraft },
        };
        pendingCreates.current.set(id, create);
        note = localNote(id, create);
        saveQueue.schedule(id, create.draft);
      }
      setNotes((current) => [note, ...current]);
      setActiveId(note.id);
      setSelectedIds([note.id]);
      lastSelectedIdRef.current = note.id;
      setView("all");
      setActiveTags([]);
      setQuery("");
      setTagDraft("");
      setNoteCardFocusRequest((request) => request + 1);
      setPaletteOpen(false);
      setMobilePane("editor");
      closeCompactSidebar();
      flash("New note");
    } catch {
      flash("Could not create note");
    }
  }, [closeCompactSidebar, flash, folderScope, saveQueue]);

  const selectNote = useCallback(
    (note: Note, extend = false) => {
      if (folderScope !== undefined && (note.folderId ?? null) !== folderScope) setFolderScope(undefined);
      setActiveId(note.id);
      setMobilePane("editor");
      setTagDraft("");
      editorLineRef.current = null;

      if (extend && lastSelectedIdRef.current) {
        const from = visibleNotes.findIndex((item) => item.id === lastSelectedIdRef.current);
        const to = visibleNotes.findIndex((item) => item.id === note.id);
        if (from >= 0 && to >= 0) {
          const [start, end] = from < to ? [from, to] : [to, from];
          setSelectedIds(visibleNotes.slice(start, end + 1).map((item) => item.id));
          return;
        }
      }

      setSelectedIds([note.id]);
      lastSelectedIdRef.current = note.id;
    },
    [visibleNotes, folderScope],
  );

  const openNoteById = useCallback(
    (noteId: string) => {
      const target = notes.find((note) => note.id === noteId);
      if (target) {
        selectNote(target);
      }
    },
    [notes, selectNote],
  );

  const navigateNote = useCallback(
    (direction: "previous" | "next", extend = false) => {
      if (!visibleNotes.length) {
        return;
      }

      const activeIndex = activeId ? visibleNotes.findIndex((note) => note.id === activeId) : -1;
      const fallbackIndex = direction === "next" ? 0 : visibleNotes.length - 1;
      const nextIndex =
        activeIndex < 0
          ? fallbackIndex
          : Math.max(0, Math.min(visibleNotes.length - 1, activeIndex + (direction === "next" ? 1 : -1)));

      selectNote(visibleNotes[nextIndex], extend);
    },
    [activeId, selectNote, visibleNotes],
  );

  const focusActiveTitle = useCallback(() => {
    if (!activeId) {
      return;
    }
    setTitleFocusRequest((request) => ({ noteId: activeId, token: (request?.token ?? 0) + 1 }));
  }, [activeId]);

  const focusActiveContent = useCallback(() => {
    if (!activeId) {
      return;
    }
    setContentFocusRequest((request) => ({ noteId: activeId, token: (request?.token ?? 0) + 1 }));
  }, [activeId]);

  const focusActiveNoteCard = useCallback(() => {
    if (!activeId) {
      return;
    }
    setNoteCardFocusRequest((request) => request + 1);
  }, [activeId]);

  const handleDelete = useCallback(async () => {
    const ids = selectedIds.length ? selectedIds : activeNote ? [activeNote.id] : [];
    if (!ids.length) {
      return;
    }
    const selected = new Set(ids);
    const deletedNotes = notes.filter((note) => selected.has(note.id));
    const deleteIndex = Math.max(0, notes.findIndex((note) => selected.has(note.id)));
    try {
      await Promise.all(ids.map((id) => deleteNoteEverywhere(id)));
      for (const id of ids) {
        historyRef.current.delete(id);
        saveQueue.discard(id);
      }
      const deleted = new Set(ids);
      const rest = notes.filter((note) => !deleted.has(note.id));
      const nextActive = rest[0] ?? null;
      setNotes(rest);
      setActiveId(nextActive?.id ?? null);
      setSelectedIds(nextActive ? [nextActive.id] : []);
      setMobilePane(nextActive ? "editor" : "notes");
      lastSelectedIdRef.current = nextActive?.id ?? null;
      deletedHistoryRef.current.undo.push({ notes: deletedNotes, index: deleteIndex });
      deletedHistoryRef.current.redo = [];
      armDeleteUndo({ notes: deletedNotes, index: deleteIndex });
      flash(ids.length === 1 ? "Note deleted" : `${ids.length} notes deleted`);
    } catch {
      flash(ids.length === 1 ? "Could not delete note" : "Could not delete notes");
    }
  }, [activeNote, selectedIds, notes, flash, armDeleteUndo]);

  const toggleFavorite = useCallback(() => {
    if (!activeNote) {
      return;
    }
    patchActive({ favorite: !activeNote.favorite });
    flash(activeNote.favorite ? "Removed from favorites" : "Added to favorites");
  }, [activeNote, patchActive, flash]);

  const favoriteNote = useCallback(
    (note: Note) => {
      const next = { ...note, favorite: !note.favorite, updatedAt: new Date().toISOString() };
      setNotes((current) => current.map((item) => (item.id === note.id ? next : item)));
      persist(next);
      flash(next.favorite ? "Added to favorites" : "Removed from favorites");
    },
    [persist, flash],
  );

  const duplicateNote = useCallback(
    async (note: Note) => {
      try {
        const created = await createNote({ ...toDraft(note), folderId: note.folderId ?? null, title: note.title ? `${note.title} (copy)` : "" });
        setNotes((current) => [created, ...current]);
        setActiveId(created.id);
        setSelectedIds([created.id]);
        lastSelectedIdRef.current = created.id;
        flash("Note duplicated");
      } catch {
        flash("Could not duplicate note");
      }
    },
    [flash],
  );

  const deleteSingleNote = useCallback(
    async (note: Note) => {
      const index = Math.max(0, notes.findIndex((item) => item.id === note.id));
      try {
        await deleteNoteEverywhere(note.id);
        saveQueue.discard(note.id);
        setNotes((current) => current.filter((item) => item.id !== note.id));
        setSelectedIds((current) => current.filter((id) => id !== note.id));
        setActiveId((current) => (current === note.id ? null : current));
        if (lastSelectedIdRef.current === note.id) {
          lastSelectedIdRef.current = null;
        }
        deletedHistoryRef.current.undo.push({ notes: [note], index });
        deletedHistoryRef.current.redo = [];
        armDeleteUndo({ notes: [note], index });
        flash("Note deleted");
      } catch {
        flash("Could not delete note");
      }
    },
    [notes, flash, armDeleteUndo],
  );

  const toggleFilterTag = useCallback((tag: string) => {
    const normalized = normalizeTag(tag);
    if (!normalized) {
      return;
    }
    setView("all");
    setActiveTags((current) =>
      current.includes(normalized)
        ? current.filter((item) => item !== normalized)
        : [...current, normalized],
    );
  }, []);

  const addFilterTag = useCallback((tag: string) => {
    const normalized = normalizeTag(tag);
    if (!normalized) {
      return;
    }
    setActiveTags((current) =>
      current.includes(normalized) ? current : [...current, normalized],
    );
  }, []);

  const removeFilterTag = useCallback((tag: string) => {
    setActiveTags((current) => current.filter((item) => item !== tag));
  }, []);

  const clearFilters = useCallback(() => {
    setActiveTags([]);
    setQuery("");
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((current) => (current === "dark" ? "light" : "dark"));
  }, []);

  const addTag = useCallback(() => {
    if (!activeNote) {
      return;
    }
    const tag = normalizeTag(tagDraft);
    if (!tag || activeNote.tags.includes(tag)) {
      setTagDraft("");
      return;
    }
    patchActive({ tags: [...activeNote.tags, tag] });
    setTagDraft("");
  }, [activeNote, tagDraft, patchActive]);

  const removeTag = useCallback(
    (tag: string) => {
      if (!activeNote) {
        return;
      }
      patchActive({ tags: activeNote.tags.filter((item) => item !== tag) });
    },
    [activeNote, patchActive],
  );

  const assistantContext = useCallback(
    (defaultScope: "all" | "note" = "note"): ChatContext => {
    if (!activeNote) return { scope: "all" };
    const range = getSelectionRange(
      document.querySelector<HTMLDivElement>(".markdown-editor"),
    );
    const text = range ? selectedText(activeNote.content, range) : "";
    if (range && text.trim())
      return {
        scope: "selection",
        noteId: activeNote.id,
        selection: { range, text, content: activeNote.content },
      };
    if (defaultScope === "all") return { scope: "all" };
    return { scope: "note", noteId: activeNote.id };
  },
    [activeNote],
  );

  const openAssistant = useCallback(() => {
    if (!aiEnabled) return;
    chat.show(assistantContext());
    setMobilePane("editor");
  }, [aiEnabled, chat.show, assistantContext]);

  const runAI = useCallback(
    (action: AIAction) => {
      if (!aiEnabled || !activeNote) return;
      const prompt =
        chatActions.find((item) => item.action === action)?.prompt ??
        "Improve the clarity of this text.";
      void chat.send(prompt, action, assistantContext());
      setMobilePane("editor");
    },
    [activeNote, aiEnabled, chat.send, assistantContext],
  );

  const applyChatResult = (turn: ChatTurn) => {
    if (!activeNote) return;
    const patch = chatPatch(turn, activeNote);
    if (!patch) {
      flash("The note changed. Ask for an updated suggestion.");
      return;
    }
    patchActive(patch);
    chat.markApplied(turn.id, activeNote, { ...activeNote, ...patch });
    flash("Applied — undo is available");
  };

  const openPalette = useCallback(
    (mode: PaletteMode) => {
      if (mode === "ask" && aiEnabled) {
        chat.show({ scope: "all" });
        setMobilePane("editor");
        setPaletteOpen(false);
        return;
      }
      setPaletteMode(mode);
      setPaletteOpen(true);
    },
    [aiEnabled, chat.show],
  );

  const actions = useMemo<PaletteAction[]>(
    () => [
      { label: "New note", meta: "", icon: <Plus size={14} strokeWidth={2} />, kbd: "⌘N", run: handleNew },
      ...(aiEnabled
        ? [
            {
              label: "Ask my notes",
              meta: "semantic question",
              icon: <MessageCircleQuestion size={14} strokeWidth={1.9} />,
              kbd: "⌘⇧K",
              run: () => openPalette("ask"),
            },
            {
              label: "Summarize note",
              meta: activeNote?.title || "Untitled",
              icon: <AlignLeft size={14} strokeWidth={1.9} />,
              run: () => {
                setPaletteOpen(false);
                void runAI("summarize");
              },
            },
            {
              label: "Extract tasks",
              meta: activeNote?.title || "Untitled",
              icon: <ListTodo size={14} strokeWidth={1.9} />,
              run: () => {
                setPaletteOpen(false);
                void runAI("extract_tasks");
              },
            },
          ]
        : []),
      { label: "Toggle favorite", meta: "", icon: <Star size={14} strokeWidth={1.9} />, kbd: "⌘F", run: toggleFavorite },
    ],
    [handleNew, openPalette, activeNote, runAI, toggleFavorite, aiEnabled],
  );

  useShortcuts({
    onCommandPalette: () => openPalette("search"),
    onAskPalette: () => {
      if (aiEnabled) {
        openPalette("ask");
      }
    },
    onCreateNote: () => void handleNew(),
    onDelete: () => void handleDelete(),
    onToggleFavorite: toggleFavorite,
    onToggleSidebar: () => {
      const opening = sidebarHidden;
      setNavPinned(opening);
      setSidebarHidden(!opening);
    },
    onToggleTheme: toggleTheme,
    onUndo: undoActive,
    onRedo: redoActive,
    onNavigateNote: (direction) => {
      if (!paletteOpen) {
        navigateNote(direction, false);
        setNoteCardFocusRequest((request) => request + 1);
      }
    },
    onFocusActiveContent: focusActiveContent,
    onEscape: () => setPaletteOpen(false),
  });

  const applyMoves = async (moves: NoteMove[], remember = true) => {
    if (folderBusy.current)
      throw new Error("Please wait for the current move to finish.");
    folderBusy.current = true;
    setMoving(true);
    const previous = moves.map((move) => ({
      noteId: move.noteId,
      folderId:
        notesRef.current.find((note) => note.id === move.noteId)?.folderId ??
        null,
    }));
    const patchFolders = (changes: NoteMove[]) =>
      setNotes((current) =>
        current.map((note) => {
          const change = changes.find((move) => move.noteId === note.id);
          return change ? { ...note, folderId: change.folderId } : note;
        }),
      );
    patchFolders(moves);
    try {
      // A note the server has not seen yet is created in its new folder later.
      const onServer = moves.filter((move) => {
        const create = pendingCreates.current.get(move.noteId);
        if (create) {
          create.folderId = move.folderId;
          // Re-queue the draft so the new folder is also saved on the device.
          const draft = saveQueue.pendingEntries.get(move.noteId);
          if (draft) saveQueue.schedule(move.noteId, draft);
        }
        return !create;
      });
      if (onServer.length > 0) await moveNotes(onServer);
      setMoveUndo(remember ? previous : null);
      if (folderScope !== undefined) {
        const leaving = new Set(
          moves
            .filter((move) => move.folderId !== folderScope)
            .map((move) => move.noteId),
        );
        setSelectedIds((ids) => ids.filter((id) => !leaving.has(id)));
        setActiveId((id) => (id && leaving.has(id) ? null : id));
      }
    } catch (error) {
      patchFolders(previous);
      throw error;
    } finally {
      folderBusy.current = false;
      setMoving(false);
    }
  };
  const moveTo = (ids: string[], folderId: string | null) =>
    applyMoves(ids.map((noteId) => ({ noteId, folderId })));
  const chooseFolder = (id: string | null) => {
    setListHidden(false);
    setNavPinned(true);
    setFolderScope(id);
    setView("all");
    setMobilePane("notes");
    const first = notes.find(
      (note) =>
        (note.folderId ?? null) === id &&
        matchesFilter(note, { query, tags: activeTags }),
    );
    setActiveId(first?.id ?? null);
    setSelectedIds(first ? [first.id] : []);
    closeCompactSidebar();
  };
  const openMove = (ids: string[]) => {
    if (ids.length) setFolderDialog({ kind: "move", ids });
  };

  const shellStyle = {
    "--sidebar-width": `${navigationWidth}px`,
    "--notes-width": `${notesWidth}px`,
  } as CSSProperties;

  return (
    <div
      className={`app-shell mobile-${mobilePane}${listHidden ? " editor-focused" : ""}${inviteCount ? " has-invites" : ""}`}
      style={shellStyle}
    >
      <Sidebar
        foldersSlot={
          <FolderNav
            folders={sortedFolders}
            notes={notes}
            selected={folderScope}
            onSelect={chooseFolder}
            onCreate={() => setFolderDialog({ kind: "new" })}
            onEdit={(folder) => setFolderDialog({ kind: "edit", folder })}
            onDelete={(folder) => setFolderDialog({ kind: "edit", folder, confirmDelete: true })}
            onDrop={(ids, id) =>
              void moveTo(
                ids.filter((noteId) =>
                  notes.some((note) => note.id === noteId),
                ),
                id,
              ).catch((error: Error) => flash(error.message))
            }
          />
        }
        folderSelected={folderScope !== undefined}
        notes={notes}
        view={view}
        activeTags={activeTags}
        hidden={sidebarHidden}
        onViewChange={(nextView) => {
          setFolderScope(undefined);
          setView(nextView);
          setActiveTags([]);
          setQuery("");
          setMobilePane("notes");
          closeCompactSidebar();
        }}
        onToggleTag={(tag) => {
          toggleFilterTag(tag);
          setMobilePane("notes");
          closeCompactSidebar();
        }}
        onNew={() => void handleNew()}
        onToggleCollapse={() => {
          setNavPinned(false);
          setSidebarHidden(true);
        }}
        user={user}
        authProvider={authProvider}
        onLogout={async () => { await prepareNavigation(); clearThreads(user.id); await onLogout(); }}
        onInviteCountChange={setInviteCount}
        onInviteAccepted={(noteId) =>
          void listNotes()
            .then((next) => {
              const accepted = next.find((note) => note.id === noteId);
              if (!accepted) return;
              // Add only the new note so unsaved local edits of other notes stay intact.
              setNotes((current) => (current.some((note) => note.id === noteId) ? current : [accepted, ...current]));
              selectNote(accepted);
            })
            .catch(() => flash("Could not load notes"))
        }
        onResizeStart={(event) => startColumnResize("navigation", event)}
        onResizeBy={(delta) =>
          setColumnWidth("navigation", navigationWidth + delta)
        }
      />

      {!sidebarHidden ? (
        <button
          className="sidebar-scrim"
          type="button"
          onClick={() => {
            setNavPinned(false);
            setSidebarHidden(true);
          }}
          aria-label="Close navigation"
        />
      ) : null}

      {view === "graph" ? (
        <GraphView
          sidebarHidden={sidebarHidden}
          onToggleSidebar={() => {
            setNavPinned(true);
            setSidebarHidden(false);
          }}
          notes={notes}
          folders={folders}
          activeId={activeId}
          onSelect={selectNote}
          onResizeStart={(event) => startColumnResize("notes", event)}
          onResizeBy={(delta) => setColumnWidth("notes", notesWidth + delta)}
        />
      ) : view === "insights" ? (
        <InsightsView
          sidebarHidden={sidebarHidden}
          onToggleSidebar={() => {
            setNavPinned(true);
            setSidebarHidden(false);
          }}
          notes={notes}
          folders={folders}
          onSelect={selectNote}
          onResizeStart={(event) => startColumnResize("notes", event)}
          onResizeBy={(delta) => setColumnWidth("notes", notesWidth + delta)}
        />
      ) : (
        <NotesColumn
          currentUserId={user.id}
          onShareNote={(note) => { selectNote(note); setShareOpen(true); }}
          title={
            folderScope === undefined
              ? titleForView(view)
              : folderScope === null
                ? "No folder"
                : (folders.find((folder) => folder.id === folderScope)?.name ??
                  "Folder")
          }
          folders={folders}
          showFolders={folderScope === undefined}
          onMoveNotes={openMove}
          onSearchAll={
            folderScope !== undefined && (query.trim() || activeTags.length)
              ? () => setFolderScope(undefined)
              : undefined
          }
          notes={visibleNotes}
          activeId={activeId}
          selectedIds={selectedIds}
          query={query}
          activeTags={activeTags}
          sidebarHidden={sidebarHidden}
          focusRequest={noteCardFocusRequest}
          onQueryChange={setQuery}
          onAddTag={addFilterTag}
          onRemoveTag={removeFilterTag}
          onClearFilters={clearFilters}
          onNew={() => void handleNew()}
          onSelect={selectNote}
          onSelectionChange={setSelectedIds}
          onDeleteSelected={() => void handleDelete().then(() => { setMobilePane("notes"); setSelectedIds([]); })}
          onFavoriteNote={favoriteNote}
          onDuplicateNote={(note) => void duplicateNote(note)}
          onDeleteNote={(note) => void deleteSingleNote(note)}
          onNavigate={navigateNote}
          onFocusTitle={focusActiveTitle}
          onFocusContent={focusActiveContent}
          onToggleSidebar={() => {
            setNavPinned(true);
            setSidebarHidden(false);
          }}
          onResizeStart={(event) => startColumnResize("notes", event)}
          onResizeBy={(delta) => setColumnWidth("notes", notesWidth + delta)}
        />
      )}

      <div className="editor-workspace">
        <NoteEditor
          key={activeNote?.id ?? "empty"}
          listHidden={listHidden}
          onToggleList={() => setListHidden(!listHidden)}
          folderControl={
            activeNote && ownsNote(activeNote) ? (
              <button
                className="editor-folder-button"
                onClick={() => openMove([activeNote.id])}
                aria-label="Move note to folder"
                title="Move to folder"
              >
                <FolderIcon
                  size={14}
                  style={{
                    color:
                      folderColors[
                        folders.find(
                          (folder) => folder.id === activeNote.folderId,
                        )?.color ?? "slate"
                      ],
                  }}
                />
                <span>
                  {folders.find((folder) => folder.id === activeNote.folderId)
                    ?.name ?? "No folder"}
                </span>
                <ChevronDown size={12} />
              </button>
            ) : null
          }
          note={activeNote}
          notes={notes}
          onOpenNote={openNoteById}
          tagDraft={tagDraft}
          assistantBusy={chat.busy}
          assistantUnread={chat.unread}
          assistantOpen={chat.open}
          onOpenAssistant={() => (chat.open ? chat.close() : openAssistant())}
          titleFocusRequest={titleFocusRequest}
          contentFocusRequest={contentFocusRequest}
          onTitleChange={(title) => patchActive({ title })}
          onContentChange={(content) => {
            if (activeNote) patchNote(activeNote.id, { content });
          }}
          onSave={() => saveQueue.flush()}
          onUploadImage={async (file) => {
            if (!activeNote) {
              throw new Error("No note selected");
            }
            if (!navigator.onLine)
              throw new Error("Images cannot be added while offline.");
            if (pendingCreates.current.has(activeNote.id))
              throw new Error("Wait for this note to sync before adding images.");
            try {
              return await uploadNoteImage(activeNote.id, file);
            } catch (error) {
              flash(
                error instanceof Error
                  ? error.message
                  : "Could not upload image",
              );
              throw error;
            }
          }}
          onTagDraftChange={setTagDraft}
          onAddTag={addTag}
          onRemoveTag={removeTag}
          onToggleFavorite={toggleFavorite}
          onDelete={() => void handleDelete()}
          onShare={() => setShareOpen(true)}
          onDiscuss={liveNoteId ? () => setDiscussionOpen((open) => !open) : undefined}
          discussionOpen={discussionOpen}
          peers={peers}
          onCaretChange={(caret) => liveRef.current?.session.setCaret(caret)}
          onDiagramPresence={(diagram) => liveRef.current?.session.setDiagram(diagram)}
          onSearch={() => openPalette("search")}
          onToggleTheme={toggleTheme}
          onFocusNoteList={focusActiveNoteCard}
          onBackToNotes={() => setMobilePane("notes")}
          onAssist={(action) => void runAI(action)}
          onCaretLineChange={(line) => {
            editorLineRef.current = line;
          }}
          onUndo={() => void undoNoteContent()}
          onRedo={() => void redoNoteContent()}
          aiEnabled={aiEnabled}
          theme={theme}
        />

        {discussionOpen && liveNoteId && activeNote ? (
          <NoteDiscussion
            note={activeNote}
            messages={messages}
            currentUserId={user.id}
            onSend={async (body) => addMessage(await postMessage(activeNote.id, body))}
            onClose={() => setDiscussionOpen(false)}
          />
        ) : null}

        {aiEnabled && (
          <AssistantPanel
            chat={chat}
            note={activeNote}
            notes={notes}
            theme={theme}
            onApply={applyChatResult}
            onOpenNote={openNoteById}
            onAction={runAI}
          />
        )}
      </div>

      <CommandPalette
        open={paletteOpen}
        mode={paletteMode}
        notes={notes}
        actions={actions}
        askState={{ status: "idle", answer: "", sourceIds: [] }}
        onModeChange={openPalette}
        onAsk={(question) => {
          setPaletteOpen(false);
          void chat.send(question, undefined, { scope: "all" });
        }}
        onSelectNote={selectNote}
        onClose={() => setPaletteOpen(false)}
      />

      {shareOpen && activeNote ? (
        <ShareDialog
          note={activeNote}
          currentUserId={user.id}
          onClose={() => setShareOpen(false)}
          onSharedChange={(shared, participants) => {
            const id = activeNote.id;
            notesRef.current = notesRef.current.map((note) => (note.id === id ? { ...note, shared, participants } : note));
            setNotes(notesRef.current);
          }}
          onLeft={() => {
            const left = activeNote.id;
            setShareOpen(false);
            notesRef.current = notesRef.current.filter((note) => note.id !== left);
            setNotes(notesRef.current);
            setActiveId(null);
          }}
        />
      ) : null}
      {folderDialog ? (
        <FolderDialog
          state={folderDialog}
          folders={sortedFolders}
          currentFolderId={
            folderDialog.kind === "move" && folderDialog.ids.length === 1
              ? (notes.find((note) => note.id === folderDialog.ids[0])
                  ?.folderId ?? null)
              : undefined
          }
          onClose={() => setFolderDialog(null)}
          onMove={moveTo}
          onSave={async (draft, id) => {
            const folder = await saveFolder(draft, id);
            setFolders((current) => [
              ...current.filter((item) => item.id !== folder.id),
              folder,
            ]);
            if (folderDialog.kind === "new") {
              setNavPinned(true);
              setFolderScope(folder.id);
              setView("all");
              setQuery("");
              setActiveTags([]);
              setActiveId(null);
              setSelectedIds([]);
              setMobilePane("notes");
            }
            return folder;
          }}
          onDelete={async (folder) => {
            await deleteFolder(folder.id);
            setFolders((current) =>
              current.filter((item) => item.id !== folder.id),
            );
            setNotes((current) =>
              current.map((note) =>
                note.folderId === folder.id
                  ? { ...note, folderId: null }
                  : note,
              ),
            );
            setMoveUndo(null);
            if (folderScope === folder.id) setFolderScope(null);
            flash("Folder deleted. Notes kept in No folder.");
          }}
        />
      ) : null}
      {moveUndo ? (
        <div className="action-toast" role="status">
          <span>
            {moveUndo.length === 1
              ? "Note moved"
              : `${moveUndo.length} notes moved`}
          </span>
          <button
            disabled={moving}
            onClick={() =>
              void applyMoves(moveUndo, false).catch((error: Error) =>
                flash(error.message),
              )
            }
          >
            Undo
          </button>
          <button
            aria-label="Dismiss move notification"
            onClick={() => setMoveUndo(null)}
          >
            ×
          </button>
        </div>
      ) : null}
      {deleteUndo ? (
        <div className="action-toast" role="status">
          <span>
            {deleteUndo.notes.length === 1
              ? "Note deleted"
              : `${deleteUndo.notes.length} notes deleted`}
          </span>
          <button onClick={() => void undoDeletedNotes()}>Undo</button>
          <button
            aria-label="Dismiss delete notification"
            onClick={() => setDeleteUndo(null)}
          >
            ×
          </button>
        </div>
      ) : null}
      <div
        className={`note-save-status${saveState === "error" || !online ? " is-warning" : ""}`}
        role="status"
        aria-live="polite"
      >
        {!online
          ? saveQueue.dirty
            ? `Offline · ${pendingLabel(saveQueue.pendingEntries.size)} kept on this device`
            : "Offline · Changes will be saved on reconnection."
          : saveState === "error"
            ? `Could not save. ${pendingLabel(saveQueue.pendingEntries.size)} kept on this device, retrying.`
            : saveState === "saved"
              ? "All changes saved"
              : "Saving…"}
        {saveState === "error" && online ? (
          <button onClick={() => void saveQueue.flush().catch(() => {})}>
            Retry
          </button>
        ) : null}
      </div>
      <Toast message={toast} />
    </div>
  );
}

function pendingLabel(count: number) {
  return count === 1 ? "1 change" : `${count} changes`;
}

function toDraft(note: Note): NoteDraft {
  return {
    title: note.title,
    content: note.content,
    tags: note.tags,
    favorite: note.favorite,
  };
}

function sameDraft(a: NoteDraft | undefined, b: NoteDraft | undefined) {
  if (!a || !b) {
    return false;
  }
  return (
    a.title === b.title &&
    a.content === b.content &&
    a.favorite === b.favorite &&
    a.tags.length === b.tags.length &&
    a.tags.every((tag, index) => tag === b.tags[index])
  );
}

function titleForView(view: ViewKey) {
  return {
    all: "All notes",
    recent: "Recent",
    favorites: "Favorites",
    tasks: "Tasks",
    graph: "Graph",
    insights: "Insights",
  }[view];
}

function hasTask(content: string) {
  return /☐|\b(todo|buy|call|book|fix|send|write|ask|get|need)\b/i.test(content);
}

function readLastActiveNoteId(): string | null {
  try {
    return localStorage.getItem("paper.lastActiveNoteId");
  } catch {
    return null;
  }
}

function matchesCompactNavigation() {
  return (
    window.matchMedia?.("(max-width: 1100px)").matches ??
    window.innerWidth <= 1100
  );
}

function matchesMobileLayout() {
  return (
    window.matchMedia?.("(max-width: 900px)").matches ??
    window.innerWidth <= 900
  );
}

function initialColumnWidth(column: ResizableColumn) {
  const fallback =
    column === "navigation"
      ? Math.round(Math.min(240, Math.max(200, window.innerWidth * 0.14)))
      : Math.round(Math.min(340, Math.max(270, window.innerWidth * 0.2)));
  try {
    const stored = Number(localStorage.getItem(`paper.${column}Width`));
    return Number.isFinite(stored) && stored > 0 ? clampColumnWidth(column, stored) : fallback;
  } catch {
    return fallback;
  }
}

function clampColumnWidth(column: ResizableColumn, width: number) {
  return Math.round(Math.min(column === "navigation" ? 280 : 420, Math.max(column === "navigation" ? 180 : 240, width)));
}

function initialTheme(): Theme {
  try {
    const saved = localStorage.getItem("paper.theme");
    if (saved === "light" || saved === "dark") {
      return saved;
    }
  } catch {
    // Fall back to system preference when storage is unavailable.
  }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function normalizeTag(tag: string) {
  return tag.trim().toLowerCase().replace(/^#/, "");
}
