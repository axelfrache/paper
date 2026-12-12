import { APIError } from "./api";
import { localDelete, localGet, localSet } from "./localStore";
import type { Folder, Note, NoteDraft } from "../types/note";

/** A draft waiting to reach the server, with the version it was edited from. */
export type OutboxEntry = { draft: NoteDraft; baseUpdatedAt: string };
export type Outbox = Record<string, OutboxEntry>;

const key = (userId: string, name: string) => `${userId}:${name}`;

/** True when a request failed because the network is unreachable, not because the server refused it. */
export function isNetworkError(error: unknown) {
  return !(error instanceof APIError);
}

export const readCachedNotes = (userId: string) =>
  localGet<Note[]>(key(userId, "notes"));
export const cacheNotes = (userId: string, notes: Note[]) =>
  localSet(key(userId, "notes"), notes);
export const readCachedFolders = (userId: string) =>
  localGet<Folder[]>(key(userId, "folders"));
export const cacheFolders = (userId: string, folders: Folder[]) =>
  localSet(key(userId, "folders"), folders);

/** A note created on this device that the server does not know yet. */
export type PendingCreate = {
  folderId: string | null;
  createdAt: string;
  draft: NoteDraft;
};
export type Creates = Record<string, PendingCreate>;

export async function readCreates(userId: string): Promise<Creates> {
  return (await localGet<Creates>(key(userId, "creates"))) ?? {};
}

export async function writeCreates(userId: string, creates: Creates) {
  if (Object.keys(creates).length === 0)
    return localDelete(key(userId, "creates"));
  return localSet(key(userId, "creates"), creates);
}

/** Builds the note shown locally for a creation the server has not confirmed yet. */
export function localNote(id: string, create: PendingCreate): Note {
  return {
    ...create.draft,
    id,
    folderId: create.folderId,
    role: "owner",
    shared: false,
    participants: [],
    createdAt: create.createdAt,
    updatedAt: create.createdAt,
  };
}

export async function readOutbox(userId: string): Promise<Outbox> {
  return (await localGet<Outbox>(key(userId, "outbox"))) ?? {};
}

export async function writeOutbox(userId: string, outbox: Outbox) {
  if (Object.keys(outbox).length === 0)
    return localDelete(key(userId, "outbox"));
  return localSet(key(userId, "outbox"), outbox);
}

/** Puts pending local edits over the cached notes so a reload keeps them visible. */
export function applyOutbox(notes: Note[], outbox: Outbox): Note[] {
  return notes.map((note) =>
    outbox[note.id] ? { ...note, ...outbox[note.id].draft } : note,
  );
}

/**
 * Loads from the server and refreshes the cache. When the network is down it
 * falls back to the last cached copy, with pending edits applied. Server
 * refusals (401, 403...) are never masked by the cache.
 */
export async function loadWithCache<T>(
  fetcher: () => Promise<T>,
  read: () => Promise<T | undefined>,
  write: (value: T) => Promise<unknown>,
): Promise<{ value: T; fromCache: boolean }> {
  try {
    const value = await fetcher();
    void write(value);
    return { value, fromCache: false };
  } catch (error) {
    if (!isNetworkError(error)) throw error;
    const cached = await read();
    if (cached === undefined) throw error;
    return { value: cached, fromCache: true };
  }
}

export type Reconciliation = {
  /** Server notes with the edits that are safe to send applied on top. */
  notes: Note[];
  /** Edits whose note is unchanged on the server since they were made: send them. */
  replay: Outbox;
  /** Edits made from an outdated or deleted note: keep them as a separate copy. */
  conflicts: { noteId: string; draft: NoteDraft }[];
};

/**
 * Decides what to do with edits made offline once the server state is known.
 * An edit is replayed only if the server copy still has the version it was made
 * from; otherwise sending it would silently overwrite someone else's change.
 */
export function reconcile(serverNotes: Note[], outbox: Outbox): Reconciliation {
  const replay: Outbox = {};
  const conflicts: Reconciliation["conflicts"] = [];
  for (const [noteId, entry] of Object.entries(outbox)) {
    const server = serverNotes.find((note) => note.id === noteId);
    if (server && server.updatedAt === entry.baseUpdatedAt)
      replay[noteId] = entry;
    else conflicts.push({ noteId, draft: entry.draft });
  }
  return { notes: applyOutbox(serverNotes, replay), replay, conflicts };
}

/** Client-generated note id: lets a retried creation return the same note. */
export const newNoteId = () => crypto.randomUUID();

export const conflictTitle = (title: string) =>
  `${title.trim() || "Untitled"} (conflict copy)`;
