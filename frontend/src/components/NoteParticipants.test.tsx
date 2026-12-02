import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { NoteParticipants } from "./NoteParticipants";
import type { Note, NoteShare } from "../types/note";

let host: HTMLDivElement;
let root: Root;
const people: NoteShare[] = [
  { userId: "owner", name: "Alice", email: "", role: "owner" },
  {
    userId: "bob",
    name: "Bob",
    email: "",
    role: "editor",
    avatarUrl: "/avatar/bob",
  },
  { userId: "carol", name: "Carol", email: "", role: "viewer" },
  { userId: "dave", name: "Dave", email: "", role: "viewer" },
  { userId: "eve", name: "Eve", email: "", role: "viewer" },
];
const base: Note = {
  id: "note",
  title: "Project",
  content: "",
  tags: [],
  favorite: false,
  createdAt: "",
  updatedAt: "",
  shared: true,
  role: "owner",
  participants: people,
};
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("uses the same indicator for owned and received notes, excluding yourself", () => {
  for (const [user, role] of [
    ["owner", "owner"],
    ["bob", "editor"],
  ] as const) {
    act(() =>
      root.render(
        <NoteParticipants
          note={{ ...base, role }}
          currentUserId={user}
          onOpen={() => {}}
        />,
      ),
    );
    expect(host.textContent).toContain("Shared");
    expect(host.textContent).toContain("+1");
    const names = host.querySelector("button")!.title;
    expect(names).toContain(user === "owner" ? "Bob" : "Alice");
    expect(names).not.toContain(user === "owner" ? "Alice" : "Bob");
  }
});

it("opens access management and falls back to initials when a photo fails", () => {
  const open = vi.fn();
  act(() =>
    root.render(
      <NoteParticipants note={base} currentUserId="owner" onOpen={open} />,
    ),
  );
  act(() => host.querySelector("button")!.click());
  expect(open).toHaveBeenCalledOnce();
  act(() => host.querySelector("img")!.dispatchEvent(new Event("error")));
  expect(host.querySelector("img")).toBeNull();
  expect(host.querySelector(".note-participant-avatar")!.textContent).toBe("B");
});

it("removes the indicator after the last participant is removed", () => {
  act(() =>
    root.render(
      <NoteParticipants note={base} currentUserId="owner" onOpen={() => {}} />,
    ),
  );
  expect(host.querySelector("button")).not.toBeNull();
  act(() =>
    root.render(
      <NoteParticipants
        note={{ ...base, shared: false, participants: [] }}
        currentUserId="owner"
        onOpen={() => {}}
      />,
    ),
  );
  expect(host.querySelector("button")).toBeNull();
});
