import { createElement } from "react";
import type { Note } from "../types/note";
import { MarkdownView } from "../components/MarkdownView";
import { triggerDownload } from "./diagramExport";

export type NoteExportFormat = "md" | "pdf";

export function noteFileName(title: string, format: NoteExportFormat) {
  const base =
    title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "note";
  return `${base}.${format}`;
}

export function noteMarkdown(note: Pick<Note, "title" | "content">) {
  const title = note.title.trim();
  return title ? `# ${title}\n\n${note.content}` : note.content;
}

export function downloadNoteMarkdown(note: Pick<Note, "title" | "content">) {
  triggerDownload(
    new Blob([noteMarkdown(note)], { type: "text/markdown;charset=utf-8" }),
    noteFileName(note.title, "md"),
  );
}

// shortcut: PDF goes through the browser's print dialog ("Save as PDF"); Mermaid blocks render empty since they mount client-side.
export async function printNote(note: Pick<Note, "title" | "content">) {
  // Open synchronously in the click handler so popup blockers allow it.
  const win = window.open("", "_blank");
  if (!win) return;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const body = renderToStaticMarkup(
    createElement(MarkdownView, { text: note.content }),
  );
  const title = escapeHtml(note.title.trim() || "Untitled");
  win.document.write(
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>${printCss}</style></head><body><h1>${title}</h1>${body}</body></html>`,
  );
  win.document.close();
  win.addEventListener("load", () => win.print(), { once: true });
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const printCss = `
body { font: 12pt/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; color: #16181b; max-width: 44rem; margin: 2rem auto; padding: 0 1rem; }
img, svg { max-width: 100%; height: auto; }
pre { white-space: pre-wrap; background: #f4f5f7; padding: .75rem; border-radius: 6px; font-size: 10pt; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
table { border-collapse: collapse; } th, td { border: 1px solid #d6d9dd; padding: .3rem .5rem; }
blockquote { border-left: 3px solid #d6d9dd; margin-left: 0; padding-left: 1rem; color: #4c5259; }
a { color: inherit; }
h1, h2, h3, pre, table, figure { break-inside: avoid; }
`;
