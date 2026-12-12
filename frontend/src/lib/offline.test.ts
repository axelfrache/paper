import "fake-indexeddb/auto";
import { beforeEach, expect, it, vi } from "vitest";
import { APIError } from "./api";
import { localClear, localGet, localSet } from "./localStore";
import {
  loadWithCache,
  mergeDrafts,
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

const full = (title: string, content: string, tags: string[] = []) => ({
  title,
  content,
  tags,
  favorite: false,
});
const base = full("Plan", "Intro\n\nOne\n\nTwo\n\nThree", ["a"]);

it("merges edits made to different parts of the same note", () => {
  const mine = full("Plan", "Intro\n\nOne mine\n\nTwo\n\nThree", ["a"]);
  const theirs = full("Plan", "Intro\n\nOne\n\nTwo\n\nThree theirs", ["a"]);
  expect(mergeDrafts(base, mine, theirs)?.content).toBe(
    "Intro\n\nOne mine\n\nTwo\n\nThree theirs",
  );
});

it("takes the side that changed, and gives up when both changed the title", () => {
  const renamed = full("Renamed", base.content, ["a"]);
  expect(mergeDrafts(base, base, renamed)?.title).toBe("Renamed");
  expect(mergeDrafts(base, renamed, base)?.title).toBe("Renamed");
  expect(mergeDrafts(base, renamed, full("Other", base.content, ["a"]))).toBeNull();
});

it("gives up when the same text was changed in conflicting ways", () => {
  const mine = full("Plan", "Intro\n\nOne mine\n\nTwo\n\nThree", ["a"]);
  const theirs = full("Plan", "Intro\n\nOne theirs\n\nTwo\n\nThree", ["a"]);
  expect(mergeDrafts(base, mine, theirs)).toBeNull();
});

it("keeps tag additions and removals from both sides", () => {
  const start = full("t", "c", ["a", "b"]);
  const merged = mergeDrafts(
    start,
    full("t", "c", ["a", "b", "mine"]),
    full("t", "c", ["a", "theirs"]),
  );
  expect([...merged!.tags].sort()).toEqual(["a", "mine", "theirs"]);
});

it("merges instead of copying when the server note moved but edits do not clash", () => {
  const server = {
    ...note("n1", "t2"),
    title: "Plan",
    content: "Intro\n\nOne\n\nTwo\n\nThree theirs",
    tags: ["a"],
  };
  const outbox: Outbox = {
    n1: {
      draft: full("Plan", "Intro\n\nOne mine\n\nTwo\n\nThree", ["a"]),
      baseUpdatedAt: "t1",
      base,
    },
    n2: { draft: draft("lost"), baseUpdatedAt: "t1", base: full("x", "y") },
  };
  const result = reconcile([server, note("n2", "t5", "n2")], outbox);
  expect(result.merged).toEqual(["n1"]);
  expect(result.replay.n1.baseUpdatedAt).toBe("t2");
  expect(result.replay.n1.draft.content).toBe(
    "Intro\n\nOne mine\n\nTwo\n\nThree theirs",
  );
  expect(result.conflicts.map((c) => c.noteId)).toEqual(["n2"]);
});

it("merges when the other side added text earlier, shifting the position", () => {
  const start = full("Plan", "Intro line - edited while server down");
  const mine = full("Plan", "Intro line - edited while server down (local)");
  const theirs = full("Plan", "Opening line - edited while server down");
  expect(mergeDrafts(start, mine, theirs)?.content).toBe(
    "Opening line - edited while server down (local)",
  );
});

it("still reports a clash when the other side rewrote the same sentence", () => {
  const start = full("Plan", "Intro line - edited while server down");
  const mine = full("Plan", "Intro line - edited while server down (local)");
  const theirs = full("Plan", "Intro line - changed completely elsewhere");
  expect(mergeDrafts(start, mine, theirs)).toBeNull();
});
