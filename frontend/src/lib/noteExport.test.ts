import { describe, expect, it, vi } from "vitest";
import { noteFileName, noteMarkdown, printNote } from "./noteExport";

describe("note export", () => {
  it("builds a safe file name with a fallback", () => {
    expect(noteFileName("  Meeting Notes: Q4! ", "md")).toBe(
      "meeting-notes-q4.md",
    );
    expect(noteFileName("", "pdf")).toBe("note.pdf");
  });

  it("prefixes the raw content with the title as a heading", () => {
    expect(noteMarkdown({ title: "Plan", content: "- [ ] ship\n" })).toBe(
      "# Plan\n\n- [ ] ship\n",
    );
    expect(noteMarkdown({ title: " ", content: "body" })).toBe("body");
  });
});

describe("printNote", () => {
  it("writes a rendered, escaped page to a new window", async () => {
    const doc = document.implementation.createHTMLDocument("");
    const win = { document: doc, addEventListener: vi.fn(), print: vi.fn() };
    const open = vi
      .spyOn(window, "open")
      .mockReturnValue(win as unknown as Window);
    await printNote({ title: "<Plan>", content: "**bold** text" });
    expect(open).toHaveBeenCalledWith("", "_blank");
    expect(doc.body.querySelector("h1")?.textContent).toBe("<Plan>");
    expect(doc.body.querySelector("strong")?.textContent).toBe("bold");
    expect(win.addEventListener).toHaveBeenCalledWith(
      "load",
      expect.any(Function),
      { once: true },
    );
    open.mockRestore();
  });
});
