import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "../types/note";
import { createDefaultDiagram, serializeDiagramMarker, parseDiagramMarker } from "../lib/diagram";
import { getSelectionRange, placeCaret } from "../lib/markdown/dom";
import { NoteEditor } from "./NoteEditor";

let root: Root | null = null;

const note: Note = {
  id: "note-1",
  title: "Paper architecture",
  content: "Client calls an API backed by PostgreSQL.",
  tags: ["architecture"],
  favorite: false,
  createdAt: "2026-09-01T12:00:00.000Z",
  updatedAt: "2026-09-01T12:00:00.000Z",
};

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value() {
      this.setAttribute("open", "");
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value() {
      this.removeAttribute("open");
    },
  });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("NoteEditor AI integration", () => {
  it("hides the AI actions when AI is disabled", () => {
    const { host } = mount(null, false);
    expect(host.querySelector(".ai-bar-actions")).toBeNull();
    expect(host.querySelector(".ai-bar-menu")).toBeNull();
    expect(host.querySelector(".editor-topbar-history")).not.toBeNull();
    expect(host.querySelector(".ai-bar-count")).not.toBeNull();
  });

  it("shows the AI actions when AI is enabled", () => {
    const { host } = mount(null, true);
    expect(host.querySelector(".assistant-bubble")).not.toBeNull();
    expect(host.querySelector(".ai-bar-menu")).not.toBeNull();
  });

  it("opens the assistant without intercepting Enter in the editor", () => {
    const { host, onOpenAssistant } = mount(null);
    act(() =>
      host.querySelector<HTMLButtonElement>(".assistant-bubble")!.click(),
    );
    expect(onOpenAssistant).toHaveBeenCalledOnce();
    expect(host.querySelector(".ai-result-dock")).toBeNull();
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      cancelable: true,
    });
    act(() => window.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
  });

  it("fires undo and redo from the topbar buttons", () => {
    const onUndo = vi.fn();
    const onRedo = vi.fn();
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        <NoteEditor
          note={note}
          tagDraft=""
          onOpenAssistant={vi.fn()}
          titleFocusRequest={null}
          contentFocusRequest={null}
          onTitleChange={vi.fn()}
          onContentChange={vi.fn()}
          onUploadImage={vi.fn()}
          onTagDraftChange={vi.fn()}
          onAddTag={vi.fn()}
          onRemoveTag={vi.fn()}
          onToggleFavorite={vi.fn()}
          onDelete={vi.fn()}
          onSearch={vi.fn()}
          onToggleTheme={vi.fn()}
          onFocusNoteList={vi.fn()}
          onBackToNotes={vi.fn()}
          onAssist={vi.fn()}
          onCaretLineChange={vi.fn()}
          onUndo={onUndo}
          onRedo={onRedo}
          aiEnabled={true}
          theme="light"
        />,
      );
    });
    act(() => host.querySelector<HTMLButtonElement>(".editor-topbar-history button[aria-label='Undo']")?.click());
    act(() => host.querySelector<HTMLButtonElement>(".editor-topbar-history button[aria-label='Redo']")?.click());
    expect(onUndo).toHaveBeenCalledOnce();
    expect(onRedo).toHaveBeenCalledOnce();
    expect(host.querySelector(".ai-bar > .ai-bar-count")?.textContent).toBe("7 words");
  });

  it("opens the native diagram dialog with note context", () => {
    const { host } = mount(null);
    const button = Array.from(host.querySelectorAll<HTMLButtonElement>(".ai-bar button")).find(
      (item) => item.textContent === "Diagram",
    );

    act(() => button?.click());

    const dialog = host.querySelector<HTMLDialogElement>(".diagram-ai-dialog");
    const prompt = dialog?.querySelector<HTMLTextAreaElement>("textarea")?.value ?? "";
    expect(dialog?.open).toBe(true);
    expect(prompt).toContain("Title: Paper architecture");
    expect(prompt).toContain("Tags: architecture");
    expect(prompt).toContain(note.content);
  });

  it("does not leave a stale caret stuck in front of a leading resource when switching notes", () => {
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    root = createRoot(host);
    // Note A: plain text, caret placed deep in it.
    act(() => render({ ...note, id: "a", content: "one\ntwo\nthree" }, null));
    const editorA = host.querySelector<HTMLDivElement>(".markdown-editor")!;
    act(() => {
      editorA.focus();
      placeCaret(editorA, { line: 2, col: 3 });
      editorA.dispatchEvent(new KeyboardEvent("keyup", { key: "e", bubbles: true }));
    });

    // Note B: starts with a diagram. Switching must not carry A's caret onto B's first line.
    const marker = serializeDiagramMarker(createDefaultDiagram("iso"));
    act(() => render({ ...note, id: "b", content: `${marker}\nAfter` }, null));

    const editorB = host.querySelector<HTMLDivElement>(".markdown-editor")!;
    // The editor remounts fresh: no caret parked in front of the diagram.
    expect(getSelectionRange(editorB)).toBeNull();
    expect(document.activeElement).not.toBe(editorB);
  });

  it("supports compact navigation and AI actions", () => {
    const { host, onBackToNotes } = mount(null);

    act(() => host.querySelector<HTMLButtonElement>(".editor-back-button")?.click());
    expect(onBackToNotes).toHaveBeenCalledOnce();

    const menu = host.querySelector<HTMLDetailsElement>(".ai-bar-menu");
    const summarize = Array.from(menu?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
      (button) => button.textContent === "Summarize",
    );
    act(() => {
      menu?.setAttribute("open", "");
      summarize?.click();
    });
    expect(menu?.hasAttribute("open")).toBe(false);
  });
});

function render(target: Note, _unused: null, onBackToNotes = vi.fn(), onContentChange = vi.fn()) {
  root?.render(
    <NoteEditor
      note={target}
      tagDraft=""
      onOpenAssistant={vi.fn()}
      titleFocusRequest={null}
      contentFocusRequest={null}
      onTitleChange={vi.fn()}
      onContentChange={onContentChange}
      onUploadImage={vi.fn()}
      onTagDraftChange={vi.fn()}
      onAddTag={vi.fn()}
      onRemoveTag={vi.fn()}
      onToggleFavorite={vi.fn()}
      onDelete={vi.fn()}
      onSearch={vi.fn()}
      onToggleTheme={vi.fn()}
      onFocusNoteList={vi.fn()}
      onBackToNotes={onBackToNotes}
      onAssist={vi.fn()}
      onCaretLineChange={vi.fn()}
      onUndo={vi.fn()}
      onRedo={vi.fn()}
      aiEnabled={true}
      theme="light"
    />,
  );
}

function mount(_unused: null, aiEnabled = true, shown: Note = note) {
  const host = document.createElement("div");
  const onOpenAssistant = vi.fn();
  const onBackToNotes = vi.fn();
  document.body.replaceChildren(host);
  root = createRoot(host);
  act(() => {
    root?.render(
      <NoteEditor
        note={shown}
        tagDraft=""
        onShare={vi.fn()}
        onOpenAssistant={onOpenAssistant}
        titleFocusRequest={null}
        contentFocusRequest={null}
        onTitleChange={vi.fn()}
        onContentChange={vi.fn()}
        onUploadImage={vi.fn()}
        onTagDraftChange={vi.fn()}
        onAddTag={vi.fn()}
        onRemoveTag={vi.fn()}
        onToggleFavorite={vi.fn()}
        onDelete={vi.fn()}
        onSearch={vi.fn()}
        onToggleTheme={vi.fn()}
        onFocusNoteList={vi.fn()}
        onBackToNotes={onBackToNotes}
        onAssist={vi.fn()}
        onCaretLineChange={vi.fn()}
        onUndo={vi.fn()}
        onRedo={vi.fn()}
        aiEnabled={aiEnabled}
        theme="light"
      />,
    );
  });
  return { host, onOpenAssistant, onBackToNotes };
}

describe("shared notes", () => {
  it("renders a viewer's note read-only without owner actions", () => {
    const { host } = mount(null, false, { ...note, role: "viewer" });
    expect(host.querySelector<HTMLInputElement>(".editor-title")?.readOnly).toBe(true);
    expect(host.querySelector(".editor-readonly-content")?.textContent).toContain("PostgreSQL");
    expect(host.querySelector('[contenteditable="true"]')).toBeNull();
    expect(host.querySelector('[aria-label="Delete"]')).toBeNull();
    expect(host.querySelector('[aria-label="Share"]')).not.toBeNull();
  });

  it("lets an editor write but not delete", () => {
    const { host } = mount(null, false, { ...note, role: "editor" });
    expect(host.querySelector<HTMLInputElement>(".editor-title")?.readOnly).toBe(false);
    expect(host.querySelector(".editor-readonly-content")).toBeNull();
    expect(host.querySelector('[aria-label="Delete"]')).toBeNull();
  });
});

describe("diagram edits in the note", () => {
  function setup() {
    const diagram = createDefaultDiagram("flat");
    const marker = serializeDiagramMarker(diagram);
    let current = { ...note, content: marker };
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    root = createRoot(host);
    const changed = vi.fn((content: string) => {
      current = { ...current, content };
      render(current, null, undefined, changed);
    });
    act(() => render(current, null, undefined, changed));
    act(() => host.querySelector('[data-diagram-edit-line]')!.dispatchEvent(new MouseEvent("pointerdown", { button: 0, bubbles: true })));
    const svg = host.querySelector<SVGSVGElement>("svg.diagram-canvas")!;
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 300));
    act(() => {
      host.querySelector(".diagram-node")!.dispatchEvent(new MouseEvent("pointerdown", { button: 0, bubbles: true }));
      window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    });
    const input = host.querySelector<HTMLTextAreaElement>('[aria-label="Node label"]')!;
    act(() => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "Changed in diagram");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return {
      host, marker, changed,
      content: () => current.content,
      changeContent: (content: string) => act(() => { current = { ...current, content }; render(current, null, undefined, changed); }),
      close: async () => act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); }),
    };
  }

  it("saves a label into the marker before unmounting on Escape", async () => {
    const editor = setup();
    await editor.close();
    expect(editor.host.querySelector(".diagram-canvas")).toBeNull();
    expect(parseDiagramMarker(editor.content())?.nodes[0].label).toBe("Changed in diagram");
  });

  it("finds the original block if text was inserted above it", async () => {
    const editor = setup();
    editor.changeContent("New paragraph\n" + editor.marker);
    await editor.close();
    const lines = editor.content().split("\n");
    expect(lines[0]).toBe("New paragraph");
    expect(parseDiagramMarker(lines[1])?.nodes[0].label).toBe("Changed in diagram");
  });

  it("shows another person's edit in the open diagram and keeps both", async () => {
    const editor = setup();
    const remote = parseDiagramMarker(editor.marker)!;
    const edited = { ...remote, nodes: remote.nodes.map((node, index) => (index === 1 ? { ...node, label: "Edited elsewhere" } : node)) };
    editor.changeContent("Intro\n" + serializeDiagramMarker(edited));
    expect(editor.host.querySelector(".diagram-canvas")?.textContent).toContain("Edited elsewhere");
    await editor.close();
    const labels = parseDiagramMarker(editor.content().split("\n")[1])?.nodes.map((node) => node.label);
    expect(labels?.[0]).toBe("Changed in diagram");
    expect(labels?.[1]).toBe("Edited elsewhere");
  });

  it("keeps the editor open rather than overwriting a replacement block", async () => {
    const editor = setup();
    const other = serializeDiagramMarker(createDefaultDiagram("iso"));
    editor.changeContent(other);
    await editor.close();
    expect(editor.host.querySelector(".diagram-canvas")).not.toBeNull();
    expect(editor.host.querySelector('[role="alert"]')).not.toBeNull();
    expect(editor.content()).toBe(other);
  });
});
