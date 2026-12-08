import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Note, NoteShare } from "../types/note";

const api = vi.hoisted(() => ({
  listShares: vi.fn(),
  shareNote: vi.fn(),
  shareNoteWithUser: vi.fn(),
  searchUsers: vi.fn(),
  unshareNote: vi.fn(),
}));
vi.mock("../lib/api", () => api);
vi.mock("../lib/useBackLayer", () => ({ useBackLayer: () => {} }));
import { ShareDialog } from "./ShareDialog";

const owner: NoteShare = {
  userId: "owner",
  name: "Alice",
  email: "alice@example.com",
  role: "owner",
};
const editor: NoteShare = {
  userId: "editor",
  name: "Bob",
  email: "bob@example.com",
  role: "editor",
};
const note: Note = {
  id: "note",
  title: "Project",
  content: "",
  tags: [],
  favorite: false,
  role: "owner",
  createdAt: "",
  updatedAt: "",
};
let root: Root;
let host: HTMLDivElement;
const onSharedChange = vi.fn();
const onLeft = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  api.listShares.mockResolvedValue([owner, editor]);
  api.unshareNote.mockResolvedValue(undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
async function render(role: Note["role"] = "owner", id = "owner") {
  await act(async () =>
    root.render(
      <ShareDialog
        note={{ ...note, role }}
        currentUserId={id}
        onSharedChange={onSharedChange}
        onLeft={onLeft}
        onClose={() => {}}
      />,
    ),
  );
}
async function click(label: string) {
  const button = [...host.querySelectorAll("button")].find(
    (item) =>
      item.getAttribute("aria-label") === label || item.textContent === label,
  );
  expect(button, label).toBeTruthy();
  await act(async () => button!.click());
}

it("lists the owner and members and lets the owner change roles", async () => {
  api.shareNote.mockResolvedValue({ ...editor, role: "viewer" });
  await render();
  expect(host.textContent).toContain("Alice (you)");
  expect(host.textContent).toContain("Owner");
  expect(host.textContent).toContain("bob@example.com");
  expect(
    host.querySelector('[aria-label="Role for alice@example.com"]'),
  ).toBeNull();
  const select = host.querySelector<HTMLButtonElement>(
    '[aria-label="Role for bob@example.com"]',
  )!;
  await act(async () => select.click());
  const viewer = host.querySelector<HTMLElement>('[role="option"]')!;
  await act(async () => viewer.click());
  expect(api.shareNote).toHaveBeenCalledWith(
    "note",
    "bob@example.com",
    "viewer",
  );
  expect(select.textContent).toBe("Viewer");
});

it("requires confirmation before removing access and keeps owner-only notes private", async () => {
  await render();
  await click("Remove access for Bob");
  expect(api.unshareNote).not.toHaveBeenCalled();
  await click("Cancel");
  expect(api.unshareNote).not.toHaveBeenCalled();
  await click("Remove access for Bob");
  await click("Remove access");
  expect(api.unshareNote).toHaveBeenCalledWith("note", "editor");
  expect(host.textContent).not.toContain("bob@example.com");
  expect(host.textContent).toContain("Only you have access");
  expect(onSharedChange).toHaveBeenLastCalledWith(false, []);
});

it("shows access to viewers without management controls and allows leaving", async () => {
  api.listShares.mockResolvedValue([owner, { ...editor, role: "viewer" }]);
  await render("viewer", "editor");
  expect(host.querySelector("form")).toBeNull();
  expect(host.querySelector('[role="combobox"]')).toBeNull();
  expect(host.textContent).toContain("Alice");
  await click("Leave note");
  // The row button is disabled while confirmation is open; target the confirmation button.
  const confirm = host.querySelector<HTMLButtonElement>(
    ".share-confirm .share-danger",
  )!;
  await act(async () => confirm.click());
  expect(onLeft).toHaveBeenCalledOnce();
});

it("allows collaborators to manage others but protects their own role", async () => {
  api.listShares.mockResolvedValue([
    owner,
    editor,
    {
      userId: "collab",
      name: "Carol",
      email: "carol@example.com",
      role: "collaborator",
    },
  ]);
  await render("collaborator", "collab");
  expect(host.querySelector("form")).not.toBeNull();
  expect(
    host.querySelector('[aria-label="Role for bob@example.com"]'),
  ).not.toBeNull();
  expect(
    host.querySelector('[aria-label="Role for carol@example.com"]'),
  ).toBeNull();
});

it("preserves access after a failed removal", async () => {
  api.unshareNote.mockRejectedValue(new Error("Access could not be removed."));
  await render();
  await click("Remove access for Bob");
  await click("Remove access");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Access could not be removed.",
  );
  expect(host.textContent).toContain("bob@example.com");
  expect(onSharedChange).toHaveBeenLastCalledWith(true, expect.any(Array));
});

it("retries loading and never reports a failed list as an unshared note", async () => {
  api.listShares.mockRejectedValueOnce(new Error("Offline"));
  await render();
  expect(onSharedChange).not.toHaveBeenCalled();
  await click("Retry loading access");
  expect(host.textContent).toContain("bob@example.com");
  expect(onSharedChange).toHaveBeenLastCalledWith(true, expect.any(Array));
});

it("adds a person and displays their granted role", async () => {
  api.listShares.mockResolvedValue([owner]);
  api.shareNote.mockResolvedValue(editor);
  await render();
  const input = host.querySelector<HTMLInputElement>("#share-email")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "bob@example.com");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Add person");
  expect(api.shareNote).toHaveBeenCalledWith(
    "note",
    "bob@example.com",
    "editor",
  );
  expect(host.textContent).toContain("Bob");
  expect(host.textContent).toContain("No email was sent.");
  expect(onSharedChange).toHaveBeenLastCalledWith(true, expect.any(Array));
  expect(input.value).toBe("");
});

it("supports keyboard selection and Escape without changing the role", async () => {
  await render();
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Role"]')!;
  const key = async (value: string) =>
    act(async () => {
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: value,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  await act(async () => trigger.focus());
  await key("ArrowDown");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  await key("Home");
  await key("Enter");
  expect(trigger.textContent).toBe("Viewer");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  await key("Enter");
  await key("End");
  await key("Escape");
  expect(trigger.textContent).toBe("Viewer");
  expect(document.activeElement).toBe(trigger);
  expect(host.querySelector("select")).toBeNull();
});

it("shows owner and member photos and falls back to initials on failure", async () => {
  api.listShares.mockResolvedValue([
    { ...owner, avatarUrl: "/owner-avatar" },
    { ...editor, avatarUrl: "/editor-avatar" },
  ]);
  await render();
  const ownerAvatar = host.querySelector(".share-avatar-owner")!;
  expect(ownerAvatar.querySelector("img")?.getAttribute("src")).toBe(
    "/owner-avatar",
  );
  expect(host.querySelectorAll(".share-avatar img")).toHaveLength(2);
  await act(async () =>
    ownerAvatar.querySelector("img")!.dispatchEvent(new Event("error")),
  );
  expect(ownerAvatar.querySelector("img")).toBeNull();
  expect(ownerAvatar.textContent).toBe("A");
  expect(host.querySelector('img[src="/editor-avatar"]')).not.toBeNull();
});

it("suggests people by name and shares with the picked one", async () => {
  api.listShares.mockResolvedValue([owner, editor]);
  api.searchUsers.mockResolvedValue([
    { userId: "editor", name: "Bob" },
    { userId: "carol", name: "Carol" },
  ]);
  api.shareNoteWithUser.mockResolvedValue({
    userId: "carol",
    name: "Carol",
    email: "carol@example.com",
    role: "editor",
    pending: true,
  });
  await render();
  const input = host.querySelector<HTMLInputElement>("#share-email")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "ca");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
  expect(api.searchUsers).toHaveBeenCalledWith("ca");
  // People who already have access are not suggested again.
  const options = host.querySelectorAll('[role="option"]');
  expect([...options].map((option) => option.textContent)).toEqual(["CCarol"]);
  const key = (value: string) =>
    act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: value, bubbles: true }),
      );
    });
  await key("ArrowDown");
  expect(input.getAttribute("aria-activedescendant")).toBe(options[0].id);
  await key("Enter");
  expect(input.value).toBe("Carol");
  expect(host.querySelector('[role="option"]')).toBeNull();
  await click("Add person");
  expect(api.shareNoteWithUser).toHaveBeenCalledWith("note", "carol", "editor");
  expect(api.shareNote).not.toHaveBeenCalled();
  expect(host.textContent).toContain("carol@example.com");
});
