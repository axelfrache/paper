import DiffMatchPatch from "diff-match-patch";
import { APIError } from "./api";
import { localDelete, localGet, localSet } from "./localStore";
import type { Folder, Note, NoteDraft } from "../types/note";
import { randomId } from "./randomId";

/** A draft waiting to reach the server, with the version it was edited from. */
export type OutboxEntry = {
  draft: NoteDraft;
  baseUpdatedAt: string;
  /** The note as it was at baseUpdatedAt: lets an edit be merged with newer server changes. */
  base?: NoteDraft;
};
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
/** Keeps the cached copy of one note current after a successful save. */
export async function refreshCachedNote(userId: string, saved: Note) {
  const cached = await readCachedNotes(userId);
  if (!cached) return;
  const next = cached.some((note) => note.id === saved.id)
    ? cached.map((note) => (note.id === saved.id ? saved : note))
    : [saved, ...cached];
  await cacheNotes(userId, next);
}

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
  /** Edits to send: unchanged on the server since they were made, or merged with its changes. */
  replay: Outbox;
  /** Ids in replay whose draft was merged with changes made elsewhere. */
  merged: string[];
  /** Edits made from an outdated or deleted note that could not be merged: keep them as a copy. */
  conflicts: { noteId: string; draft: NoteDraft }[];
};

const toDraft = (note: Note): NoteDraft => ({
  title: note.title,
  content: note.content,
  tags: note.tags,
  favorite: note.favorite,
});

/** Picks the side that changed from base; null when both changed differently. */
function pick<T>(base: T, mine: T, theirs: T, same: (a: T, b: T) => boolean) {
  if (same(mine, base)) return { value: theirs };
  if (same(theirs, base) || same(mine, theirs)) return { value: mine };
  return null;
}

const sameText = (a: string, b: string) => a === b;
const sameTags = (a: string[], b: string[]) =>
  a.length === b.length && a.every((tag) => b.includes(tag));

/**
 * Three-way merge of a local edit with a newer server version, both made from
 * `base`. Text is merged with patches, so edits to different parts of a note
 * combine; tags keep additions and removals from both sides. Returns null when
 * the same title or text was changed in conflicting ways.
 */
export function mergeDrafts(
  base: NoteDraft,
  mine: NoteDraft,
  theirs: NoteDraft,
): NoteDraft | null {
  const title = pick(base.title, mine.title, theirs.title, sameText);
  if (!title) return null;
  let content: string;
  const whole = pick(base.content, mine.content, theirs.content, sameText);
  if (whole) content = whole.value;
  else {
    const dmp = new DiffMatchPatch();
    // Exact context only: fuzzy matching would paste an edit onto text that
    // someone else rewrote instead of reporting the clash. The distance is huge
    // so that an exact match is accepted wherever it sits: text added earlier in
    // the note by the other side shifts every later patch.
    dmp.Match_Threshold = 1e-6;
    dmp.Match_Distance = 1e9;
    dmp.Patch_DeleteThreshold = 0;
    const [patched, applied] = dmp.patch_apply(
      dmp.patch_make(base.content, mine.content),
      theirs.content,
    );
    if (!applied.every(Boolean)) return null;
    content = patched;
  }
  const removed = base.tags.filter((tag) => !mine.tags.includes(tag));
  const added = mine.tags.filter((tag) => !base.tags.includes(tag));
  const tags = [...new Set([...theirs.tags, ...added])].filter(
    (tag) => !removed.includes(tag),
  );
  // A favorite flag is low stakes: the local choice wins when both changed it.
  const favorite =
    pick(base.favorite, mine.favorite, theirs.favorite, Object.is)?.value ??
    mine.favorite;
  return { title: title.value, content, tags, favorite };
}

/**
 * Decides what to do with edits made offline once the server state is known.
 * An edit is replayed as is only if the server copy still has the version it
 * was made from. If the note moved, the edit is merged with the server
 * version; when that is not possible, sending it would overwrite someone
 * else's change, so it becomes a separate copy instead.
 */
export function reconcile(serverNotes: Note[], outbox: Outbox): Reconciliation {
  const replay: Outbox = {};
  const merged: string[] = [];
  const conflicts: Reconciliation["conflicts"] = [];
  for (const [noteId, entry] of Object.entries(outbox)) {
    const server = serverNotes.find((note) => note.id === noteId);
    if (server && server.updatedAt === entry.baseUpdatedAt) {
      replay[noteId] = entry;
      continue;
    }
    const draft =
      server && entry.base
        ? mergeDrafts(entry.base, entry.draft, toDraft(server))
        : null;
    if (server && draft) {
      replay[noteId] = {
        draft,
        baseUpdatedAt: server.updatedAt,
        base: toDraft(server),
      };
      merged.push(noteId);
    } else conflicts.push({ noteId, draft: entry.draft });
  }
  return { notes: applyOutbox(serverNotes, replay), replay, merged, conflicts };
}

/** Client-generated note id: lets a retried creation return the same note. */
export const newNoteId = () => randomId();

export const conflictTitle = (title: string) =>
  `${title.trim() || "Untitled"} (conflict copy)`;
