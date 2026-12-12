import "fake-indexeddb/auto";
import { beforeEach, expect, it, vi } from "vitest";
import { APIError } from "./api";
import { localClear, localGet, localSet } from "./localStore";
import {
  loadWithCache,
  localNote,
  readCreates,
  writeCreates,
  reconcile,
  readOutbox,
  writeOutbox,
  type Outbox,
} from "./offline";
import type { Note } from "../types/note";

const note = (id: string, updatedAt: string, title = id): Note => ({
  id,
  title,
  content: "",
  tags: [],
  favorite: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt,
});
const draft = (title: string) => ({
  title,
  content: "edited",
  tags: [],
  favorite: false,
});

beforeEach(() => localClear());

it("stores and clears values", async () => {
  await localSet("a", { n: 1 });
  expect(await localGet("a")).toEqual({ n: 1 });
  await localClear();
  expect(await localGet("a")).toBeUndefined();
});

it("keeps the outbox per user and removes it when empty", async () => {
  await writeOutbox("u1", { n1: { draft: draft("x"), baseUpdatedAt: "t1" } });
  expect(Object.keys(await readOutbox("u1"))).toEqual(["n1"]);
  expect(await readOutbox("u2")).toEqual({});
  await writeOutbox("u1", {});
  expect(await readOutbox("u1")).toEqual({});
});

it("replays edits only when the server note is unchanged", () => {
  const outbox: Outbox = {
    same: { draft: draft("mine"), baseUpdatedAt: "t1" },
    moved: { draft: draft("mine 2"), baseUpdatedAt: "t1" },
    gone: { draft: draft("mine 3"), baseUpdatedAt: "t1" },
  };
  const result = reconcile([note("same", "t1"), note("moved", "t2")], outbox);
  expect(Object.keys(result.replay)).toEqual(["same"]);
  expect(result.conflicts.map((c) => c.noteId)).toEqual(["moved", "gone"]);
  expect(result.notes.find((n) => n.id === "same")?.title).toBe("mine");
  expect(result.notes.find((n) => n.id === "moved")?.title).toBe("moved");
});

it("falls back to the cache only when the network fails", async () => {
  const write = vi.fn();
  const offline = await loadWithCache(
    () => Promise.reject(new TypeError("Failed to fetch")),
    async () => ["cached"],
    write,
  );
  expect(offline).toEqual({ value: ["cached"], fromCache: true });
  await expect(
    loadWithCache(
      () => Promise.reject(new APIError("no", 401)),
      async () => ["cached"],
      write,
    ),
  ).rejects.toBeInstanceOf(APIError);
  const online = await loadWithCache(async () => ["fresh"], async () => undefined, write);
  expect(online.fromCache).toBe(false);
  expect(write).toHaveBeenCalledWith(["fresh"]);
});

it("keeps notes created offline per user and shows them as local notes", async () => {
  const create = {
    folderId: "f1",
    createdAt: "2026-02-01T10:00:00Z",
    draft: draft("New"),
  };
  await writeCreates("u1", { n9: create });
  expect(await readCreates("u2")).toEqual({});
  const stored = await readCreates("u1");
  expect(stored.n9.draft.title).toBe("New");
  expect(localNote("n9", stored.n9)).toMatchObject({
    id: "n9",
    title: "New",
    folderId: "f1",
    role: "owner",
    updatedAt: "2026-02-01T10:00:00Z",
  });
  await writeCreates("u1", {});
  expect(await readCreates("u1")).toEqual({});
});
