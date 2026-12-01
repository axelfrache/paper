import { afterEach, expect, it, vi } from "vitest";
import {
  accountDeletionVersion,
  notifyAccountDeleted,
  onAccountDeleted,
} from "./accountDeletion";

afterEach(() => localStorage.clear());

it("clears local chat history and notifies only the deleted account", () => {
  localStorage.setItem("paper.chat.v1.a", "history");
  localStorage.setItem("paper.chat.v1.b", "keep");
  const deleted = vi.fn(),
    other = vi.fn();
  const off = onAccountDeleted("a", deleted),
    offOther = onAccountDeleted("b", other);
  const before = accountDeletionVersion("a");
  notifyAccountDeleted("a");
  expect(deleted).toHaveBeenCalledOnce();
  expect(other).not.toHaveBeenCalled();
  expect(accountDeletionVersion("a")).not.toBe(before);
  expect(localStorage.getItem("paper.chat.v1.a")).toBeNull();
  expect(localStorage.getItem("paper.chat.v1.b")).toBe("keep");
  off();
  offOther();
});

it("handles deletion from another tab and removes its listeners on unmount", () => {
  const deleted = vi.fn();
  const off = onAccountDeleted("remote", deleted);
  localStorage.setItem("paper.chat.v1.remote", "history");
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "paper.accountDeleted.remote",
      newValue: "new-version",
    }),
  );
  expect(deleted).toHaveBeenCalledOnce();
  expect(localStorage.getItem("paper.chat.v1.remote")).toBeNull();
  off();
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "paper.accountDeleted.remote",
      newValue: "another-version",
    }),
  );
  expect(deleted).toHaveBeenCalledOnce();
});
