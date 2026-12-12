import { APIError } from "./api";
import { AutosaveQueue, type SaveState } from "./autosave";
import {
  applyOutbox,
  cacheFolders,
  cacheNotes,
  conflictTitle,
  isNetworkError,
  loadWithCache,
  localNote,
  newNoteId,
  readCachedFolders,
  readCachedNotes,
  readCreates,
  readOutbox,
  reconcile,
  refreshCachedNote,
  writeCreates,
  writeOutbox,
  type Creates,
  type Outbox,
} from "./offline";
import type { Folder, Note, NoteDraft } from "../types/note";

/** The server calls the sync needs; injected so tests can use a fake server. */
export type SyncApi = {
  listNotes(): Promise<Note[]>;
  listFolders(): Promise<Folder[]>;
  createNote(
    draft: NoteDraft & { id?: string; folderId?: string | null },
  ): Promise<Note>;
  updateNote(
    id: string,
    draft: NoteDraft,
    expectedUpdatedAt?: string,
  ): Promise<Note>;
  deleteNote(id: string): Promise<void>;
  restoreNote(id: string): Promise<Note>;
};

export type SyncEvents = {
  onState(state: SaveState): void;
  /** Replaces the notes shown; receives the current list. */
  onNotes(update: (current: Note[]) => Note[]): void;
  onNotice(message: string): void;
};

export const MERGED_NOTICE =
  "Changes from another device were merged into your notes";
export const COPY_NOTICE =
  "Another device changed a note: your edits were kept as a copy";

export const toDraft = (note: Note): NoteDraft => ({
  title: note.title,
  content: note.content,
  tags: note.tags,
  favorite: note.favorite,
});

/**
 * Keeps notes usable without a connection and reconciles them afterwards.
 *
 * - Edits go to an autosave queue that is mirrored to IndexedDB, together with
 *   the server version each edit started from.
 * - Notes created offline get a client-generated id and are created on the
 *   server by the same queue, so retries never duplicate them.
 * - When the server copy moved meanwhile, an edit is merged with it if the two
 *   sides touched different parts, and kept as a separate copy otherwise.
 */
export class NoteSync {
  readonly queue: AutosaveQueue<NoteDraft>;
  /** Server version an unsent edit started from. */
  private baseVersions = new Map<string, string>();
  /** The content at that version, so the edit can be merged later. */
  private baseDrafts = new Map<string, NoteDraft>();
  /** Last content confirmed by the server, and its updatedAt. */
  private syncedDrafts = new Map<string, NoteDraft>();
  private syncedVersions = new Map<string, string>();
  /** Edits sent with the version they started from, so the server can refuse them if the note moved. */
  private replayVersions = new Map<string, string>();
  /** Notes created here that the server has not confirmed yet. */
  private pendingCreates = new Map<string, Creates[string]>();
  /** Unsynced notes the user deleted: kept so that undo can bring them back. */
  private dropped = new Map<string, Creates[string]>();

  constructor(
    private userId: string,
    private api: SyncApi,
    private events: SyncEvents,
    delay = 420,
  ) {
    this.queue = new AutosaveQueue<NoteDraft>(
      (id, draft) => this.save(id, draft),
      events.onState,
      delay,
      (pending) => this.mirror(pending),
    );
  }

  private markSynced(note: Note) {
    this.syncedDrafts.set(note.id, toDraft(note));
    this.syncedVersions.set(note.id, note.updatedAt);
  }

  private async save(id: string, draft: NoteDraft) {
    const create = this.pendingCreates.get(id);
    if (create) {
      const created = await this.api.createNote({
        ...draft,
        id,
        folderId: create.folderId,
      });
      this.pendingCreates.delete(id);
      this.markSynced(created);
      void refreshCachedNote(this.userId, created);
      this.events.onNotes((current) =>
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
    const expected = this.replayVersions.get(id);
    try {
      const saved = await this.api.updateNote(id, draft, expected);
      this.replayVersions.delete(id);
      this.markSynced(saved);
      void refreshCachedNote(this.userId, saved);
      return saved;
    } catch (error) {
      if (!(error instanceof APIError) || error.status !== 409) throw error;
      // Changed elsewhere since the offline edit: keep the edit as a copy.
      this.replayVersions.delete(id);
      const copy = await this.api.createNote({
        ...draft,
        id: newNoteId(),
        title: conflictTitle(draft.title),
      });
      const fresh = await this.api.listNotes();
      this.events.onNotes((current) => this.shown(current, fresh, [copy]));
      this.events.onNotice(COPY_NOTICE);
    }
  }

  /** Mirrors what is still unsent to the device, so a reload does not lose it. */
  private mirror(pending: ReadonlyMap<string, NoteDraft>) {
    const outbox: Outbox = {};
    for (const [id, draft] of pending) {
      const baseUpdatedAt = this.baseVersions.get(id);
      if (baseUpdatedAt)
        outbox[id] = { draft, baseUpdatedAt, base: this.baseDrafts.get(id) };
    }
    for (const id of [...this.baseVersions.keys()])
      if (!pending.has(id)) {
        this.baseVersions.delete(id);
        this.baseDrafts.delete(id);
      }
    void writeOutbox(this.userId, outbox);
    const creates: Creates = {};
    for (const [id, create] of this.pendingCreates)
      creates[id] = { ...create, draft: pending.get(id) ?? create.draft };
    void writeCreates(this.userId, creates);
  }

  /** Server notes to show, plus copies and the notes the server has not seen yet. */
  private shown(current: Note[], server: Note[], copies: Note[]): Note[] {
    const known = new Set(server.map((note) => note.id));
    const local = current.filter(
      (note) => !known.has(note.id) && this.pendingCreates.has(note.id),
    );
    return [...copies, ...local, ...server];
  }

  private currentOutbox(): Outbox {
    const outbox: Outbox = {};
    for (const [id, draft] of this.queue.pendingEntries) {
      const baseUpdatedAt = this.baseVersions.get(id);
      if (baseUpdatedAt)
        outbox[id] = { draft, baseUpdatedAt, base: this.baseDrafts.get(id) };
    }
    return outbox;
  }

  private adopt(id: string, entry: Outbox[string], replay: boolean) {
    this.baseVersions.set(id, entry.baseUpdatedAt);
    if (entry.base) this.baseDrafts.set(id, entry.base);
    if (replay) this.replayVersions.set(id, entry.baseUpdatedAt);
    this.queue.schedule(id, entry.draft);
  }

  /** An edit made by the user to a note. */
  edit(note: Note) {
    if (!this.pendingCreates.has(note.id) && !this.baseVersions.has(note.id)) {
      this.baseVersions.set(
        note.id,
        this.syncedVersions.get(note.id) ?? note.updatedAt,
      );
      const base = this.syncedDrafts.get(note.id);
      if (base) this.baseDrafts.set(note.id, base);
    }
    this.queue.schedule(note.id, toDraft(note));
  }

  /** True while the server has not seen this note yet. */
  isUnsynced(id: string) {
    return this.pendingCreates.has(id);
  }

  /** Number of notes with changes that have not reached the server. */
  get pendingCount() {
    return this.queue.pendingEntries.size;
  }

  /** Creates a note on the server, or here when the network is down. */
  async create(
    draft: NoteDraft,
    folderId: string | null,
    online = navigator.onLine,
  ): Promise<Note> {
    const id = newNoteId();
    try {
      if (!online) throw new TypeError("offline");
      const created = await this.api.createNote({ ...draft, id, folderId });
      this.markSynced(created);
      return created;
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      const create = {
        folderId,
        createdAt: new Date().toISOString(),
        draft: { ...draft },
      };
      this.pendingCreates.set(id, create);
      this.queue.schedule(id, create.draft);
      return localNote(id, create);
    }
  }

  /** Moves an unsynced note by changing its pending creation. Returns false for other notes. */
  moveLocal(id: string, folderId: string | null) {
    const create = this.pendingCreates.get(id);
    if (!create) return false;
    create.folderId = folderId;
    // Re-queue the draft so the new folder is also saved on the device.
    const draft = this.queue.pendingEntries.get(id);
    if (draft) this.queue.schedule(id, draft);
    return true;
  }

  /** Deletes a note; one the server never saw is only dropped here. */
  async delete(id: string) {
    const create = this.pendingCreates.get(id);
    if (create) {
      this.dropped.set(id, {
        ...create,
        draft: this.queue.pendingEntries.get(id) ?? create.draft,
      });
      this.pendingCreates.delete(id);
      this.queue.discard(id);
      return;
    }
    await this.api.deleteNote(id);
  }

  /** Undoes a deletion, including one that was only local. */
  async restore(id: string): Promise<Note> {
    const create = this.dropped.get(id);
    if (!create) return this.api.restoreNote(id);
    this.dropped.delete(id);
    this.pendingCreates.set(id, create);
    this.queue.schedule(id, create.draft);
    return localNote(id, create);
  }

  /** Forgets a note's unsent edits (used when it is removed or replaced). */
  discard(id: string) {
    this.queue.discard(id);
  }

  /** Loads notes and folders, from the device when the network is down. */
  async load(): Promise<{ notes: Note[]; folders: Folder[] }> {
    const [notes, folders] = await Promise.all([
      loadWithCache(
        () => this.api.listNotes(),
        () => readCachedNotes(this.userId),
        (value) => cacheNotes(this.userId, value),
      ),
      loadWithCache(
        () => this.api.listFolders(),
        () => readCachedFolders(this.userId),
        (value) => cacheFolders(this.userId, value),
      ),
    ]);
    const outbox = await readOutbox(this.userId);
    const creates = await readCreates(this.userId);
    // Register unsent creations first: queueing anything below rewrites the
    // device copy from this map, which would erase creations not yet known.
    for (const [id, create] of Object.entries(creates))
      this.pendingCreates.set(id, create);
    for (const note of notes.value) this.markSynced(note);
    let result: Note[];
    if (notes.fromCache) {
      // Offline: show the cache with unsent edits on top. They are checked on reconnection.
      result = applyOutbox(notes.value, outbox);
      for (const [id, entry] of Object.entries(outbox))
        this.adopt(id, entry, false);
    } else {
      const reconciled = reconcile(notes.value, outbox);
      for (const [id, entry] of Object.entries(reconciled.replay))
        this.adopt(id, entry, true);
      const copies = await this.saveConflictCopies(reconciled.conflicts);
      if (reconciled.conflicts.length > 0) {
        this.events.onNotice(COPY_NOTICE);
        void writeOutbox(this.userId, reconciled.replay);
      } else if (reconciled.merged.length > 0) {
        this.events.onNotice(MERGED_NOTICE);
      }
      result = [...copies, ...reconciled.notes];
    }
    // Notes created offline and not yet confirmed by the server.
    for (const [id, create] of Object.entries(creates)) {
      this.queue.schedule(id, create.draft);
      if (!result.some((note) => note.id === id))
        result = [localNote(id, create), ...result];
    }
    return { notes: result, folders: folders.value };
  }

  private async saveConflictCopies(
    conflicts: { noteId: string; draft: NoteDraft }[],
  ) {
    const copies: Note[] = [];
    for (const { noteId, draft } of conflicts) {
      this.queue.discard(noteId);
      copies.push(
        await this.api.createNote({
          ...draft,
          id: newNoteId(),
          title: conflictTitle(draft.title),
        }),
      );
    }
    return copies;
  }

  /** Called when the connection is back, and periodically while saves keep failing. */
  async syncBack() {
    const outbox = this.currentOutbox();
    if (Object.keys(outbox).length > 0) {
      try {
        const server = await this.api.listNotes();
        const result = reconcile(server, outbox);
        for (const note of server) this.markSynced(note);
        for (const [id, entry] of Object.entries(result.replay)) {
          this.replayVersions.set(id, entry.baseUpdatedAt);
          if (result.merged.includes(id)) this.adopt(id, entry, true);
        }
        const copies = await this.saveConflictCopies(result.conflicts);
        if (copies.length > 0 || result.merged.length > 0) {
          this.events.onNotes((current) =>
            this.shown(current, result.notes, copies),
          );
          this.events.onNotice(copies.length > 0 ? COPY_NOTICE : MERGED_NOTICE);
        }
      } catch (error) {
        if (isNetworkError(error)) return;
      }
    }
    void this.queue.flush().catch(() => {});
  }

  /** Retries on their own: the browser may say it is online while the server is unreachable. */
  retryFailed() {
    if (this.queue.hasFailed) void this.syncBack();
  }

  dispose() {
    this.queue.dispose();
  }
}
