import { codeLines, fencedBlocks } from "./fences";
import { tableCells, tableLines } from "./tables";
import type { CellAlign } from "./tables";
import { mermaidTitle } from "./mermaid";
import { defaultTextAlign, readAlign } from "./align";
import { listLevel } from "./lists";
import { isDivider } from "./resource";
import { parseDiagramMarker } from "../diagram";
export { parseInline, safeHref } from "./inline";
export { isDivider } from "./resource";
export type { MarkdownInline } from "./inline";
import type { Diagram } from "../diagram";
import type { TextAlign } from "./align";

export type MarkdownBlock =
  | { type: "heading"; level: number; text: string; align?: TextAlign }
  | { type: "paragraph"; text: string; align?: TextAlign }
  | { type: "quote"; text: string; align?: TextAlign }
  | { type: "ul"; items: string[]; levels?: number[] }
  | { type: "tasks"; items: Array<{ text: string; done: boolean }> }
  | { type: "ol"; items: string[]; start?: number; levels?: number[] }
  | { type: "diagram"; diagram: Diagram }
  | { type: "mermaid"; text: string; title?: string }
  | { type: "code"; text: string; language?: string }
  | { type: "table"; align: CellAlign[]; header: string[]; rows: string[][] }
  | { type: "divider" };

export function parseBlocks(raw: string): MarkdownBlock[] {
  const lines = normalizeMarkdown(raw).split("\n");
  const contexts = codeLines(lines);
  const fences = new Map(fencedBlocks(lines, contexts).map((block) => [block.start, block]));
  const tables = tableLines(lines, contexts);
  const blocks: MarkdownBlock[] = [];
  let paragraph: string[] = [];
  let paragraphAlign: TextAlign | null = null;

  const flushParagraph = () => {
    if (paragraph.length > 0) {
      // Lines merge into one paragraph here, so its first line decides the alignment.
      // The default stays implicit, exactly as it is in the source.
      const text = paragraph.join("\n");
      blocks.push(
        paragraphAlign && paragraphAlign !== defaultTextAlign
          ? { type: "paragraph", text, align: paragraphAlign }
          : { type: "paragraph", text },
      );
      paragraph = [];
      paragraphAlign = null;
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();

    const fence = fences.get(index);
    if (fence) {
      flushParagraph();
      const title = mermaidTitle(line);
      blocks.push(fence.closed && fence.language === "mermaid"
        ? { type: "mermaid", text: fence.text, ...(title ? { title } : {}) }
        : { type: "code", text: fence.text, ...(fence.language ? { language: fence.language } : {}) });
      index = fence.end;
      continue;
    }

    if (!trimmed) {
      flushParagraph();
      continue;
    }

    const table = tables[index];
    if (table?.kind === "header") {
      flushParagraph();
      // GFM pads short rows and drops cells beyond the header's column count.
      const fit = (line: string) => {
        const cells = tableCells(line);
        return Array.from({ length: table.columns }, (_, column) => cells[column] ?? "");
      };
      const rows: string[][] = [];
      index += 1;
      while (tables[index + 1]?.kind === "row") {
        index += 1;
        rows.push(fit(lines[index]));
      }
      blocks.push({ type: "table", align: table.align, header: fit(line), rows });
      continue;
    }

    const diagram = parseDiagramMarker(trimmed);
    if (diagram) {
      flushParagraph();
      blocks.push({ type: "diagram", diagram });
      continue;
    }

    if (isDivider(line)) {
      flushParagraph();
      blocks.push({ type: "divider" });
      continue;
    }

    const alignedLine = readAlign(trimmed);
    const alignment = alignedLine.align === defaultTextAlign ? {} : { align: alignedLine.align };
    const heading = alignedLine.text.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      flushParagraph();
      blocks.push({ type: "heading", level: heading[1].length, text: heading[2], ...alignment });
      continue;
    }

    const task = trimmed.match(/^-\s\[([ xX])\]\s+(.+)$/);
    if (task) {
      flushParagraph();
      const items = [{ done: task[1].toLowerCase() === "x", text: task[2] }];
      while (index + 1 < lines.length) {
        const next = lines[index + 1].trim().match(/^-\s\[([ xX])\]\s+(.+)$/);
        if (!next) {
          break;
        }
        items.push({ done: next[1].toLowerCase() === "x", text: next[2] });
        index += 1;
      }
      blocks.push({ type: "tasks", items });
      continue;
    }

    const unordered = trimmed.match(/^[-*•]\s+(.+)$/);
    if (unordered) {
      flushParagraph();
      const items = [unordered[1]];
      const levels = [listLevel(lines[index].match(/^\s*/)![0])];
      while (index + 1 < lines.length) {
        const next = lines[index + 1].trim().match(/^[-*•]\s+(.+)$/);
        if (!next) {
          break;
        }
        items.push(next[1]);
        levels.push(listLevel(lines[index + 1].match(/^\s*/)![0]));
        index += 1;
      }
      const nested = levels.some(Boolean) ? { levels } : {};
      blocks.push({ type: "ul", items, ...nested });
      continue;
    }

    const ordered = trimmed.match(/^\d+[.)]\s+(.+)$/);
    if (ordered) {
      flushParagraph();
      const items = [ordered[1]];
      const levels = [listLevel(lines[index].match(/^\s*/)![0])];
      while (index + 1 < lines.length) {
        const next = lines[index + 1].trim().match(/^\d+[.)]\s+(.+)$/);
        if (!next) {
          break;
        }
        items.push(next[1]);
        levels.push(listLevel(lines[index + 1].match(/^\s*/)![0]));
        index += 1;
      }
      const nested = levels.some(Boolean) ? { levels } : {};
      const start = parseInt(trimmed, 10);
      blocks.push({ type: "ol", items, ...(start !== 1 ? { start } : {}), ...nested });
      continue;
    }

    const quote = alignedLine.text.match(/^>\s?(.+)$/);
    if (quote) {
      flushParagraph();
      blocks.push({ type: "quote", text: quote[1], ...alignment });
      continue;
    }

    const aligned = readAlign(trimmed);
    if (paragraphAlign !== null && paragraphAlign !== aligned.align) flushParagraph();
    if (paragraphAlign === null) {
      paragraphAlign = aligned.align;
    }
    paragraph.push(aligned.text);
  }

  flushParagraph();
  return blocks;
}

export function normalizeMarkdown(raw: string) {
  return raw.replace(/\r\n?/g, "\n");
}
