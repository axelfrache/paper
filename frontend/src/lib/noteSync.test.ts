import "fake-indexeddb/auto";
import { beforeEach, expect, it, vi } from "vitest";
import { APIError } from "./api";
import { localClear } from "./localStore";
import { readCreates, readOutbox } from "./offline";
import {
  COPY_NOTICE,
  MERGED_NOTICE,
  NoteSync,
  toDraft,
  type SyncApi,
} from "./noteSync";
import type { Folder, Note, NoteDraft } from "../types/note";

/** A tiny in-memory server: every write bumps updatedAt, like the real one. */
function fakeServer() {
  const notes = new Map<string, Note>();
  let clock = 0;
  const stamp = () => `2026-01-01T00:00:${String(++clock).padStart(2, "0")}Z`;
  const state = { down: false };
  const guard = () => {
    if (state.down) throw new TypeError("Failed to fetch");
  };
  const put = (id: string, draft: NoteDraft, extra: Partial<Note> = {}) => {
    const previous = notes.get(id);
    const note: Note = {
      id,
      createdAt: previous?.createdAt ?? stamp(),
      ...draft,
      ...extra,
      updatedAt: stamp(),
    };
    notes.set(id, note);
    return note;
  };
  const api: SyncApi & { calls: string[] } = {
    calls: [],
    async listNotes() {
      guard();
      return [...notes.values()];
    },
    async listFolders() {
      guard();
      return [] as Folder[];
    },
    async createNote(draft) {
      guard();
      api.calls.push(`create:${draft.id}`);
      const id = draft.id ?? `srv-${notes.size}`;
      const existing = notes.get(id);
      if (existing) return existing;
      return put(id, draft, { folderId: draft.folderId ?? null });
    },
    async updateNote(id, draft, expected) {
      guard();
      api.calls.push(`update:${id}:${expected ?? ""}`);
      const current = notes.get(id);
      if (!current) throw new APIError("not found", 404);
      if (expected && current.updatedAt !== expected)
        throw new APIError("changed elsewhere", 409);
      return put(id, draft);
    },
    async deleteNote(id) {
      guard();
      api.calls.push(`delete:${id}`);
      notes.delete(id);
    },
    async restoreNote(id) {
      guard();
      api.calls.push(`restore:${id}`);
      return notes.get(id)!;
    },
  };
  return { api, notes, state, put };
}

const draft = (title: string, content = ""): NoteDraft => ({
  title,
  content,
  tags: [],
  favorite: false,
});

function setup() {
  const server = fakeServer();
  const shown: { notes: Note[] } = { notes: [] };
  const notices: string[] = [];
  const sync = new NoteSync(
    "u1",
    server.api,
    {
      onState: () => {},
      onNotes: (update) => {
        shown.notes = update(shown.notes);
      },
      onNotice: (message) => notices.push(message),
    },
    0,
  );
  return { ...server, sync, shown, notices };
}

beforeEach(() => localClear());

it("saves an edit and remembers the version confirmed by the server", async () => {
  const t = setup();
  const original = t.put("n1", draft("Plan", "one"));
  await t.sync.load();
  t.sync.edit({ ...original, content: "two" });
  await t.sync.queue.flush();
  expect(t.notes.get("n1")!.content).toBe("two");
  expect(await readOutbox("u1")).toEqual({});
});

it("keeps an edit made while the server is down and sends it when it is back", async () => {
  const t = setup();
  const original = t.put("n1", draft("Plan", "one"));
  await t.sync.load();
  t.state.down = true;
  t.sync.edit({ ...original, content: "two" });
  await expect(t.sync.queue.flush()).rejects.toThrow();
  const outbox = await readOutbox("u1");
  expect(outbox.n1.draft.content).toBe("two");
  expect(outbox.n1.base?.content).toBe("one");
  expect(t.sync.pendingCount).toBe(1);

  t.state.down = false;
  t.api.calls.length = 0;
  await t.sync.syncBack();
  await t.sync.queue.flush();
  expect(t.notes.get("n1")!.content).toBe("two");
  expect(t.sync.pendingCount).toBe(0);
});

it("merges an edit with a change made elsewhere to another part of the note", async () => {
  const t = setup();
  const original = t.put("n1", draft("Plan", "Intro line\n\nMiddle\n\nEnd"));
  await t.sync.load();
  t.state.down = true;
  t.sync.edit({ ...original, content: "Intro line\n\nMiddle\n\nEnd (mine)" });
  await expect(t.sync.queue.flush()).rejects.toThrow();
  t.state.down = false;
  t.put("n1", draft("Plan", "Opening line\n\nMiddle\n\nEnd"));

  await t.sync.syncBack();
  await t.sync.queue.flush();
  expect(t.notes.get("n1")!.content).toBe(
    "Opening line\n\nMiddle\n\nEnd (mine)",
  );
  expect(t.notices).toContain(MERGED_NOTICE);
  expect(t.notes.size).toBe(1);
  expect(t.api.calls.at(-1)).toMatch(/^update:n1:2026/);
});

it("keeps a copy when both sides rewrote the same passage", async () => {
  const t = setup();
  const original = t.put("n1", draft("Plan", "same sentence here"));
  await t.sync.load();
  t.state.down = true;
  t.sync.edit({ ...original, content: "my sentence here" });
  await expect(t.sync.queue.flush()).rejects.toThrow();
  t.state.down = false;
  t.put("n1", draft("Plan", "their sentence here"));

  await t.sync.syncBack();
  await t.sync.queue.flush();
  expect(t.notes.get("n1")!.content).toBe("their sentence here");
  const copy = [...t.notes.values()].find((n) => n.id !== "n1")!;
  expect(copy.title).toBe("Plan (conflict copy)");
  expect(copy.content).toBe("my sentence here");
  expect(t.notices).toContain(COPY_NOTICE);
});

it("keeps a copy when the server refuses a stale write at the last moment", async () => {
  const t = setup();
  const original = t.put("n1", draft("Plan", "same"));
  await t.sync.load();
  t.state.down = true;
  t.sync.edit({ ...original, content: "mine" });
  await expect(t.sync.queue.flush()).rejects.toThrow();
  t.state.down = false;
  // Replay with a version the server no longer has: 409 at send time.
  t.put("n1", draft("Plan", "theirs"));
  const stale = (t.sync as unknown as { replayVersions: Map<string, string> })
    .replayVersions;
  stale.set("n1", original.updatedAt);
  await t.sync.queue.flush();
  expect([...t.notes.values()].some((n) => n.content === "mine")).toBe(true);
  expect(t.notices).toContain(COPY_NOTICE);
});

it("creates a note while offline and sends it with its own id once back", async () => {
  const t = setup();
  t.state.down = true;
  const created = await t.sync.create(draft("Born offline"), null, false);
  expect(t.notes.size).toBe(0);
  expect(t.sync.isUnsynced(created.id)).toBe(true);
  expect((await readCreates("u1"))[created.id].draft.title).toBe(
    "Born offline",
  );

  t.state.down = false;
  await t.sync.queue.flush();
  expect(t.notes.get(created.id)!.title).toBe("Born offline");
  expect(t.sync.isUnsynced(created.id)).toBe(false);
  expect(await readCreates("u1")).toEqual({});
});

it("does not call the server to delete, move or restore a note it never saw", async () => {
  const t = setup();
  t.state.down = true;
  const created = await t.sync.create(draft("Local"), null, false);
  expect(t.sync.moveLocal(created.id, "f1")).toBe(true);
  expect((await readCreates("u1"))[created.id].folderId).toBe("f1");

  await t.sync.delete(created.id);
  expect(t.api.calls).toEqual([]);
  expect(await readCreates("u1")).toEqual({});

  const back = await t.sync.restore(created.id);
  expect(back.id).toBe(created.id);
  expect(t.sync.isUnsynced(created.id)).toBe(true);
  expect(t.api.calls).toEqual([]);
});

it("shows cached notes with unsent edits and local notes when starting offline", async () => {
  const first = setup();
  const original = first.put("n1", draft("Plan", "one"));
  await first.sync.load();
  first.state.down = true;
  first.sync.edit({ ...original, content: "two" });
  await expect(first.sync.queue.flush()).rejects.toThrow();
  const local = await first.sync.create(draft("Offline note"), null, false);

  // The device copy is written in the background.
  await vi.waitFor(async () =>
    expect(Object.keys(await readCreates("u1"))).toContain(local.id),
  );

  const second = setup();
  second.put("n1", draft("Plan", "one"));
  second.state.down = true;
  const loaded = await second.sync.load();
  expect(loaded.notes.find((n) => n.id === "n1")!.content).toBe("two");
  expect(loaded.notes.some((n) => n.id === local.id)).toBe(true);
  expect(second.sync.pendingCount).toBe(2);
});

it("retries failed saves only when something failed", async () => {
  const t = setup();
  const original = t.put("n1", draft("Plan", "one"));
  await t.sync.load();
  t.api.calls.length = 0;
  t.sync.retryFailed();
  expect(t.api.calls).toEqual([]);
  t.state.down = true;
  t.sync.edit({ ...original, content: "two" });
  await expect(t.sync.queue.flush()).rejects.toThrow();
  t.state.down = false;
  t.sync.retryFailed();
  await vi.waitFor(() => expect(t.notes.get("n1")!.content).toBe("two"));
  expect(toDraft(t.notes.get("n1")!).content).toBe("two");
});

it("keeps notes created offline in the list while reconciling other notes", async () => {
  const t = setup();
  const original = t.put("n1", draft("Plan", "Intro\n\nMiddle\n\nEnd"));
  await t.sync.load();
  t.state.down = true;
  t.sync.edit({ ...original, content: "Intro\n\nMiddle\n\nEnd (mine)" });
  await expect(t.sync.queue.flush()).rejects.toThrow();
  const local = await t.sync.create(draft("Born offline"), null, false);
  t.shown.notes = [local, original];
  t.state.down = false;
  t.put("n1", draft("Plan", "Opening\n\nMiddle\n\nEnd"));

  await t.sync.syncBack();
  expect(t.shown.notes.map((n) => n.id)).toEqual([local.id, "n1"]);
  expect(t.shown.notes.find((n) => n.id === "n1")!.content).toBe(
    "Opening\n\nMiddle\n\nEnd (mine)",
  );
});
