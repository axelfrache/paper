import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useShortcuts } from "./useShortcuts";

it("undoes and redoes only while Ctrl or Cmd is pressed", async () => {
  const onUndo = vi.fn();
  const onRedo = vi.fn();
  const handlers = {
    onCommandPalette: vi.fn(),
    onAskPalette: vi.fn(),
    onCreateNote: vi.fn(),
    onDelete: vi.fn(),
    onToggleFavorite: vi.fn(),
    onToggleSidebar: vi.fn(),
    onToggleTheme: vi.fn(),
    onUndo,
    onRedo,
    onNavigateNote: vi.fn(),
    onFocusActiveContent: vi.fn(),
    onEscape: vi.fn(),
  };
  function Host() {
    useShortcuts(handlers);
    return null;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const press = (key: string, init: KeyboardEventInit = {}) =>
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  try {
    await act(async () => root.render(<Host />));

    // A Control keydown whose keyup never reaches the page must not leave the modifier stuck.
    press("Control", { ctrlKey: true });
    press("z");
    press("y");
    expect(onUndo).not.toHaveBeenCalled();
    expect(onRedo).not.toHaveBeenCalled();

    press("z", { ctrlKey: true });
    press("z", { metaKey: true, shiftKey: true });
    press("y", { ctrlKey: true });
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onRedo).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
