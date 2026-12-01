import { codeLines } from "./fences";

export type CellAlign = "left" | "center" | "right" | null;
export type TableLine = { kind: "header" | "separator" | "row"; columns: number; align: CellAlign[] };

/** Splits a GFM table row into raw cell parts; pipes escaped as `\|` stay in the cell. */
export function tableParts(line: string) {
  const parts: string[] = [];
  let current = "";
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] === "\\" && index + 1 < line.length) {
      current += line[index] + line[index + 1];
      index += 1;
    } else if (line[index] === "|") {
      parts.push(current);
      current = "";
    } else current += line[index];
  }
  parts.push(current);
  // A leading or trailing pipe frames the row instead of opening an empty cell.
  const first = parts.length > 1 && !parts[0].trim() ? 1 : 0;
  const last = parts.length - 1 > first && !parts[parts.length - 1].trim() ? parts.length - 2 : parts.length - 1;
  return { parts, first, last };
}

export function tableCells(line: string) {
  const { parts, first, last } = tableParts(line);
  return parts.slice(first, last + 1).map((cell) => cell.trim());
}

function delimiterAlign(line: string): CellAlign[] | null {
  if (!line.includes("|")) return null;
  const cells = tableCells(line);
  if (!cells.every((cell) => /^:?-+:?$/.test(cell))) return null;
  return cells.map((cell) =>
    cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : cell.startsWith(":") ? "left" : null,
  );
}

/** Per-line GFM table context, shared by the read view and the editor. */
export function tableLines(lines: string[], contexts = codeLines(lines)): Array<TableLine | null> {
  const result: Array<TableLine | null> = lines.map(() => null);
  for (let index = 0; index + 1 < lines.length; index += 1) {
    const header = lines[index];
    if (contexts[index] || contexts[index + 1] || !header.includes("|")) continue;
    const align = delimiterAlign(lines[index + 1]);
    const columns = tableCells(header).length;
    if (!align || align.length !== columns) continue;
    result[index] = { kind: "header", columns, align };
    result[index + 1] = { kind: "separator", columns, align };
    index += 2;
    while (index < lines.length && !contexts[index] && lines[index].trim() && lines[index].includes("|")) {
      result[index] = { kind: "row", columns, align };
      index += 1;
    }
    index -= 1;
  }
  return result;
}
