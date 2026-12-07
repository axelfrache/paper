import { codeLines, fencedBlocks } from "./fences";
import { highlightLines } from "./highlight";
import type { CodeToken } from "./highlight";
import { parseMermaidMarker } from "./mermaid";
import { diagramToSvgMarkup, parseDiagramMarker } from "../diagram";
import { parseInline } from "./inline";
import type { MarkdownInline } from "./inline";
import { defaultTextAlign, readAlign } from "./align";
import { isDivider } from "./render";
import { isResourceLine, standaloneImage } from "./resource";
import { tableLines, tableParts } from "./tables";
import type { TableLine } from "./tables";
import { bulletMarker, listLevel, orderedMarker } from "./lists";

const syntaxColor = "var(--muted)";
const diagramPreviewCache = new Map<string, string>();
const emptyNoteIndex = new Map<string, string>();

export function editorContexts(lines: string[]) {
  const code = codeLines(lines);
  const highlighted = new Map<number, CodeToken[]>();
  for (const block of fencedBlocks(lines, code)) {
    const body = lines.slice(block.start + 1, block.closed ? block.end : block.end + 1);
    highlightLines(body, block.language).forEach((tokens, offset) => highlighted.set(block.start + 1 + offset, tokens));
  }
  return { code, tables: tableLines(lines, code), highlighted };
}

export function renderEditableMarkdown(value: string, activeLine: number, selectedResourceLine = -1, noteIndex: Map<string, string> = emptyNoteIndex) {
  const lines = value.split("\n");
  const context = editorContexts(lines);
  const html = lines.map((_, index) => renderEditorLine(lines, index, context, activeLine, selectedResourceLine, noteIndex)).join("");
  // Only a resource needs an extra line: the caret cannot sit inside an image or a
  // diagram, whereas a divider line holds it fine. The extra line is not part of the source.
  const lastLine = lines[lines.length - 1] ?? "";
  return !context.code[lines.length - 1] && isResourceLine(lastLine) ? `${html}${renderEditableLine("", false, lines.length, false, noteIndex)}` : html;
}

/** Renders one line with its document context (fences, tables), as the full render would. */
export function renderEditorLine(
  lines: string[],
  index: number,
  context: ReturnType<typeof editorContexts>,
  activeLine: number,
  selectedResourceLine = -1,
  noteIndex: Map<string, string> = emptyNoteIndex,
) {
  const line = lines[index] ?? "";
  const active = index === activeLine;
  const code = context.code[index];
  if (code === "fence") {
    // Fence markers stay in the source but only show while the caret is on them.
    const content = line ? syntaxMark(line, active) : "";
    return `<div data-line="${index}" class="markdown-editor-code markdown-editor-code-fence" style="min-height:1.75em;">${content}${active && line ? "" : "<br />"}</div>`;
  }
  if (code) {
    const tokens = context.highlighted.get(index) ?? [{ text: line }];
    const html = tokens.map((token) => (token.kind ? `<span class="code-${token.kind}">${escapeHtml(token.text)}</span>` : escapeHtml(token.text))).join("");
    return `<div data-line="${index}" class="markdown-editor-code" style="min-height:1.75em;">${html || "<br />"}</div>`;
  }
  const table = context.tables[index];
  if (table) return renderTableLine(line, index, table, active, noteIndex);
  return renderEditableLine(line, active, index, index === selectedResourceLine, noteIndex);
}

function renderTableLine(line: string, index: number, table: TableLine, active: boolean, noteIndex: Map<string, string>) {
  if (table.kind === "separator") {
    return `<div data-line="${index}" class="markdown-editor-table-separator${active ? " is-active" : ""}">${syntaxMark(line, active)}${active ? "" : "<br />"}</div>`;
  }
  const { parts, first, last } = tableParts(line);
  const leading = first ? `${parts[0]}|` : "";
  const trailing = last < parts.length - 1 ? `|${parts[last + 1]}` : "";
  const mark = (text: string) => (text ? syntaxMark(text, active) : "");
  const cells = parts.slice(first, last + 1).map((cell, offset) => {
    const column = first + offset;
    const content = cell.trim();
    const lead = content ? cell.slice(0, cell.indexOf(content)) : cell;
    const tail = cell.slice(lead.length + content.length);
    const align = table.align[offset] ? ` style="text-align:${table.align[offset]};"` : "";
    return `<span class="markdown-editor-table-cell"${align}>${mark((column === first ? leading : "|") + lead)}${parseInline(content).map((node) => inlineNode(node, active, noteIndex)).join("")}${mark(tail + (column === last ? trailing : ""))}</span>`;
  });
  return `<div data-line="${index}" class="markdown-editor-table-row${table.kind === "header" ? " is-header" : ""}" style="grid-template-columns:repeat(${table.columns},minmax(0,1fr));">${cells.join("")}</div>`;
}

export function hiddenPrefixLength(rawLine: string) {
  const { text: raw } = readAlign(rawLine);
  let match = /^#{1,6}\s+/.exec(raw);
  if (match) {
    return match[0].length;
  }
  match = /^\s*-\s\[[ xX]\]\s+/.exec(raw);
  if (match) {
    return match[0].length;
  }
  match = /^\s*(?:[-*]|\d+[.)])\s+/.exec(raw);
  if (match) {
    return match[0].length;
  }
  match = /^>\s+/.exec(raw);
  if (match) {
    return match[0].length;
  }
  return 0;
}

export function renderEditableLine(rawLine: string, active: boolean, index: number, selectedResource = false, noteIndex: Map<string, string> = emptyNoteIndex) {
  const mermaid = parseMermaidMarker(rawLine);
  if (mermaid) {
    return resourceBlock(rawLine, index, "diagram", [
      `<span class="markdown-editor-diagram-header">${diagramTitleButton(index, mermaid.title)}<span class="markdown-editor-diagram-meta">${diagramSourceButton(index)}${diagramResourceActions(index)}</span></span>`,
      `<span class="markdown-editor-diagram-preview mermaid-preview" data-mermaid="${escapeAttribute(mermaid.text)}" role="figure" aria-label="Mermaid diagram"></span>`,
      `<span data-mermaid-resize-line="${index}" class="markdown-editor-diagram-width-resize" aria-hidden="true"></span>`,
    ].join(""), selectedResource, mermaid.width);
  }
  // The alignment marker is stripped from what is drawn and handed back to the DOM as a
  // decoration, so `readSource` still reconstructs the line exactly as it is stored.
  const { text: raw, align } = readAlign(rawLine);
  const alignStyle = align === defaultTextAlign ? "" : `text-align:${align};`;
  const alignMark =
    align === defaultTextAlign ? "" : `<span data-deco="1" data-source="{align=${align}}"></span>`;
  const base = `min-height:1.75em;${alignStyle}`;
  const deco = (html: string) => `<span data-deco="1" style="color:var(--muted);">${html}</span>`;
  let match: RegExpExecArray | null;

  match = /^(#{1,6})(\s+)(.*)$/.exec(raw);
  if (match) {
    const sizes = ["22px", "18px", "15.5px", "15px", "14.5px", "14px"];
    const level = match[1].length;
    const margin = level === 1 ? "18px 0 4px" : "14px 0 2px";
    return `<div data-line="${index}" style="${base}font-size:${sizes[level - 1]};font-weight:640;letter-spacing:0;line-height:1.45;margin:${margin};">${syntaxMark(match[1] + match[2])}${inlineMarkdown(match[3], active, noteIndex)}${alignMark}</div>`;
  }

  match = /^(\s*)(-\s\[([ xX])\])(\s+)(.*)$/.exec(raw);
  if (match) {
    const [, indent, mark, state, space, text] = match;
    const done = state.toLowerCase() === "x";
    const check = `${indent && syntaxMark(indent)}${deco(`<button type="button" role="checkbox" aria-checked="${done}" aria-label="Toggle task" contenteditable="false" data-check="${index}" style="cursor:pointer;font-size:13px;margin-right:8px;color:${done ? "var(--accent)" : "var(--muted)"};">${done ? "☑" : "☐"}</button>`)}${syntaxMark(mark + space)}`;
    return `<div data-line="${index}" style="${base}${listIndent(indent)}display:flex;align-items:baseline;">${check}<span style="flex:1;min-width:0;${done ? "color:var(--muted);text-decoration:line-through;" : ""}">${inlineMarkdown(text, active, noteIndex)}</span>${alignMark}</div>`;
  }

  if (isDivider(raw)) {
    // The rule must be a direct flex child for `flex: 1` to stretch it.
    return `<div data-line="${index}" class="markdown-editor-divider" style="${base}display:flex;align-items:center;gap:10px;">${dividerMark(raw)}<span data-deco="1" class="markdown-editor-divider-rule"></span></div>`;
  }

  match = /^(\s*)((\d+)([.)]))(\s+)(.*)$/.exec(raw);
  if (match) {
    const [, indent, mark, number, separator, space, text] = match;
    const label = orderedMarker(Number(number), listLevel(indent)) + separator;
    return `<div data-line="${index}" style="${base}${listIndent(indent)}display:flex;align-items:baseline;gap:8px;">${indent && syntaxMark(indent)}${deco(escapeHtml(label))}${syntaxMark(mark + space)}<span style="flex:1;min-width:0;">${inlineMarkdown(text, active, noteIndex)}</span>${alignMark}</div>`;
  }

  match = /^(\s*)(-|\*)(\s+)(.*)$/.exec(raw);
  if (match) {
    const [, indent, mark, space, text] = match;
    const bullet = `${indent && syntaxMark(indent)}${deco(`<span style="margin-right:8px;">${bulletMarker(listLevel(indent))}</span>`)}${syntaxMark(mark + space)}`;
    return `<div data-line="${index}" style="${base}${listIndent(indent)}display:flex;align-items:baseline;padding-left:2px;">${bullet}<span style="flex:1;min-width:0;">${inlineMarkdown(text, active, noteIndex)}</span>${alignMark}</div>`;
  }

  match = /^(>)(\s+)(.*)$/.exec(raw);
  if (match) {
    return `<div data-line="${index}" style="${base}border-left:2px solid var(--line);padding-left:12px;color:var(--muted);">${syntaxMark(match[1] + match[2])}${inlineMarkdown(match[3], active, noteIndex)}${alignMark}</div>`;
  }

  const diagram = parseDiagramMarker(raw);
  if (diagram) {
    let svg = diagramPreviewCache.get(raw);
    if (!svg) {
      svg = diagramToSvgMarkup(diagram, 320);
      if (diagramPreviewCache.size >= 32) diagramPreviewCache.delete(diagramPreviewCache.keys().next().value!);
      diagramPreviewCache.set(raw, svg);
    }
    const preview = [
      `<span class="markdown-editor-diagram-header">`,
      diagramTitleButton(index, diagram.title),
      `<span class="markdown-editor-diagram-meta">${diagramSourceButton(index)}<button type="button" data-diagram-edit-line="${index}" class="markdown-editor-diagram-edit" aria-label="Edit diagram" title="Edit diagram"></button><button type="button" data-diagram-export-line="${index}" class="markdown-editor-diagram-export" aria-label="Download diagram" title="Download PNG"></button>${diagramResourceActions(index)}</span>`,
      `</span>`,
      `<span class="markdown-editor-diagram-preview">${svg}</span>`,
      `<span data-diagram-resize-line="${index}" class="markdown-editor-diagram-resize" aria-hidden="true"></span>`,
      `<span data-diagram-width-resize-line="${index}" class="markdown-editor-diagram-width-resize" aria-hidden="true"></span>`,
    ].join("");
    return resourceBlock(raw, index, "diagram", preview, selectedResource, diagram.preview?.width);
  }

  const image = standaloneImage(raw);
  if (image?.safe) {
    const resized = image.width ? " is-resized" : "";
    const preview = [
      `<span class="markdown-editor-image${resized}"><img src="${escapeAttribute(image.href)}" alt="${escapeAttribute(image.alt)}" draggable="false" /></span>`,
      `<span data-image-resize-line="${index}" class="markdown-editor-image-resize" aria-hidden="true"></span>`,
    ].join("");
    return resourceBlock(raw, index, "image", preview, selectedResource, image.width);
  }

  if (!raw.length) {
    return `<div data-line="${index}" style="${base}"><br /></div>`;
  }
  return `<div data-line="${index}" style="${base}">${inlineMarkdown(raw, active, noteIndex)}${alignMark}</div>`;
}

function resourceBlock(
  raw: string,
  index: number,
  kind: "diagram" | "image",
  preview: string,
  selected: boolean,
  width?: number,
) {
  const selection = selected ? " is-selected" : "";
  const surfaceClass = kind === "diagram" ? " markdown-editor-diagram-card" : " markdown-editor-image-card";
  const surfaceStyle = width ? ` style="width:min(100%, ${width}px);"` : "";
  // Diagram cards carry their own copy/delete buttons inside the header meta row (see above);
  // floating them here too would overlap the header's edit/download controls.
  const floatingActions =
    kind === "image"
      ? `<button type="button" data-resource-copy-line="${index}" class="markdown-editor-resource-copy" aria-label="Copy ${kind}" title="Copy"></button><button type="button" data-resource-delete-line="${index}" class="markdown-editor-resource-delete" aria-label="Delete ${kind}" title="Delete">×</button>`
      : "";
  return [
    `<div data-line="${index}" data-resource-line="${index}" data-resource-kind="${kind}" data-source="${escapeAttribute(raw)}" contenteditable="false" class="markdown-editor-resource-line${selection}">`,
    `<span data-deco="1" data-resource-surface="${index}"${kind === "diagram" ? ` data-diagram-line="${index}"` : ""} class="markdown-editor-resource-surface${surfaceClass}"${surfaceStyle}>${preview}${floatingActions}</span>`,
    `<span data-resource-caret-line="${index}" contenteditable="true" class="markdown-editor-resource-caret"><br /></span>`,
    `</div>`,
  ].join("");
}

function diagramSourceButton(index: number) {
  return `<button type="button" data-diagram-source-line="${index}" class="markdown-editor-diagram-source" aria-label="Edit diagram source" title="Edit source"></button>`;
}

function diagramTitleButton(index: number, title?: string) {
  return `<span class="markdown-diagram-title-slot"><button type="button" data-diagram-title-line="${index}" class="markdown-diagram-title-button${title ? "" : " is-empty"}" aria-label="${title ? "Edit diagram title" : "Add diagram title"}" title="${escapeAttribute(title || "Add a title")}">${escapeHtml(title || "Add a title…")}</button></span>`;
}

function diagramResourceActions(index: number) {
  return `<button type="button" data-resource-copy-line="${index}" class="markdown-editor-diagram-copy" aria-label="Copy diagram" title="Copy"></button><button type="button" data-resource-delete-line="${index}" class="markdown-editor-diagram-delete" aria-label="Delete diagram" title="Delete"></button>`;
}

function inlineMarkdown(raw: string, active: boolean, noteIndex: Map<string, string>) {
  return raw.length ? parseInline(raw).map((node) => inlineNode(node, active, noteIndex)).join("") : "<br />";
}

function inlineNode(node: MarkdownInline, active: boolean, noteIndex: Map<string, string>): string {
  if (node.type === "escape") return `${syntaxMark("\\")}${escapeHtml(node.text)}`;
  if (node.type === "text") {
    return escapeHtml(node.text);
  }
  if (node.type === "wikilink") {
    const id = noteIndex.get(node.title.trim().toLowerCase());
    const content = id
      ? `<a href="#" data-open-note="${escapeAttribute(id)}" class="markdown-wikilink">${escapeHtml(node.title)}</a>`
      : `<span class="markdown-link-invalid markdown-wikilink-broken">${escapeHtml(node.title)}</span>`;
    return `${syntaxMark("[[")}${content}${syntaxMark("]]", false, "close")}`;
  }
  if (node.type === "image") {
    const marker = imageMarker(node);
    if (!node.safe) {
      return escapeHtml(marker);
    }
    const resized = node.width ? " is-resized" : "";
    const style = node.width ? ` style="width:min(100%, ${node.width}px);"` : "";
    return `${syntaxMark(marker)}<span class="markdown-editor-image${resized}"${style}><img src="${escapeAttribute(node.href)}" alt="${escapeAttribute(node.alt)}" draggable="false" /></span>`;
  }
  if (node.type === "code") {
    const content = `<code>${escapeHtml(node.text)}</code>`;
    return `${syntaxMark(node.delimiter ?? "`")}${content}${syntaxMark(node.delimiter ?? "`", false, "close")}`;
  }
  if (node.type === "superscript") {
    return `${syntaxMark("^")}<sup>${escapeHtml(node.text)}</sup>`;
  }
  if (node.type === "strong") {
    const content = `<strong>${node.children.map((child) => inlineNode(child, active, noteIndex)).join("")}</strong>`;
    return `${syntaxMark("**")}${content}${syntaxMark("**", false, "close")}`;
  }
  if (node.type === "em") {
    const content = `<em>${node.children.map((child) => inlineNode(child, active, noteIndex)).join("")}</em>`;
    return `${syntaxMark("*")}${content}${syntaxMark("*", false, "close")}`;
  }
  if (node.type === "strike") {
    const content = `<s>${node.children.map((child) => inlineNode(child, active, noteIndex)).join("")}</s>`;
    return `${syntaxMark("~~")}${content}${syntaxMark("~~", false, "close")}`;
  }
  if (node.type === "underline") {
    const content = `<u>${node.children.map((child) => inlineNode(child, active, noteIndex)).join("")}</u>`;
    return `${syntaxMark("<u>")}${content}${syntaxMark("</u>", false, "close")}`;
  }
  const children = node.text.map((child) => inlineNode(child, active, noteIndex)).join("");
  const content = node.safe
    ? `<a href="${escapeAttribute(node.href)}" target="_blank" rel="noreferrer"${node.title ? ` title="${escapeAttribute(node.title)}"` : ""}>${children}</a>`
    : `<span class="markdown-link-invalid">${children}</span>`;
  return `${syntaxMark("[", active)}${content}${syntaxMark(`](${node.source})`, active, "close")}`;
}

function imageMarker(node: Extract<MarkdownInline, { type: "image" }>) {
  return `![${node.alt}](${node.source})${node.width ? `{width=${node.width}}` : ""}`;
}

function listIndent(indent: string) {
  const level = listLevel(indent);
  return level ? `margin-left:${level * 1.5}em;` : "";
}

function syntaxMark(mark: string, active = false, side: "open" | "close" = "open") {
  if (active) {
    return `<span data-syntax-side="${side}" style="color:${syntaxColor};">${escapeHtml(mark)}</span>`;
  }
  return `<span data-syntax-mark="1" data-syntax-side="${side}" style="display:none;">${escapeHtml(mark)}</span>`;
}

function dividerMark(mark: string) {
  return `<span data-syntax-mark="1" style="display:inline-block; width:0; overflow:visible; white-space:nowrap; color:transparent; caret-color:var(--text); user-select:none; pointer-events:none;">${escapeHtml(mark)}</span>`;
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttribute(value: string) {
  return escapeHtml(value).replace(/'/g, "&#39;");
}
