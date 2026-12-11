import { safeHref } from "./inline";

const escapeText = (text: string) =>
  text.replace(/\\/g, "\\\\").replace(/([`*_[\]<>~#])/g, "\\$1");
const blockTags = new Set([
  "P",
  "DIV",
  "SECTION",
  "ARTICLE",
  "HEADER",
  "FOOTER",
  "MAIN",
  "FIGURE",
  "FIGCAPTION",
]);
const ignoredTags = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "IFRAME",
  "OBJECT",
  "SVG",
  "META",
  "LINK",
  "TEMPLATE",
]);

export function clipboardHtmlToMarkdown(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  const children = (node: Node): string =>
    Array.from(node.childNodes)
      .map(convert)
      .reduce((result, part) => {
        if (result.endsWith("\n") && !part.trim()) return result;
        if (result.endsWith("\n") && part.startsWith("\n"))
          return result + part.replace(/^\n+/, "");
        return result + part;
      }, "");
  const mark = (text: string, marker: string) =>
    text.replace(/^(\s*)([\s\S]*?)(\s*)$/, (_, before, content, after) =>
      content ? `${before}${marker}${content}${marker}${after}` : text,
    );
  const destination = (href: string) =>
    href
      .replace(/\s/g, (char) => encodeURIComponent(char))
      .replace(/\(/g, "%28")
      .replace(/\)/g, "%29");
  const convert = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE)
      return escapeText(
        (node.textContent ?? "")
          .replace(/[\t\r\n ]+/g, " ")
          .replace(/\u00a0/g, " "),
      );
    if (
      !(node instanceof HTMLElement) ||
      ignoredTags.has(node.tagName) ||
      node.hidden ||
      node.style.display === "none"
    )
      return "";
    const tag = node.tagName;
    if (tag === "BR") return "\n";
    if (tag === "HR") return "\n\n---\n\n";
    if (tag === "PRE") {
      const text = (node.textContent ?? "")
        .replace(/\r\n?/g, "\n")
        .replace(/\n$/, "");
      const longest = Math.max(
        2,
        ...(text.match(/`+/g) ?? []).map((run) => run.length),
      );
      const fence = "`".repeat(longest + 1);
      const language =
        /(?:^|\s)language-([\w+-]+)/.exec(
          node.querySelector("code")?.className ?? node.className,
        )?.[1] ?? "";
      return `\n\n${fence}${language}\n${text}\n${fence}\n\n`;
    }
    if (tag === "CODE") {
      const text = (node.textContent ?? "").replace(/\n/g, " ");
      const delimiter = "`".repeat(
        Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length)) + 1,
      );
      const pad =
        text.startsWith("`") ||
        text.endsWith("`") ||
        (text.startsWith(" ") && text.endsWith(" "))
          ? " "
          : "";
      return `${delimiter}${pad}${text}${pad}${delimiter}`;
    }
    if (tag === "UL" || tag === "OL") {
      let number = Number.parseInt(node.getAttribute("start") ?? "1", 10) || 1;
      const items = Array.from(node.children)
        .filter((child) => child.tagName === "LI")
        .map((item) => {
          const checkbox = item.querySelector<HTMLInputElement>(
            'input[type="checkbox"]',
          );
          const prefix = checkbox
            ? `- [${checkbox.checked || checkbox.hasAttribute("checked") ? "x" : " "}] `
            : tag === "OL"
              ? `${number++}. `
              : "- ";
          const text = children(item).trim();
          return prefix + text.replace(/\n/g, `\n${" ".repeat(prefix.length)}`);
        });
      return `\n\n${items.join("\n")}\n\n`;
    }
    if (tag === "TABLE") {
      const rows = Array.from(node.querySelectorAll("tr"))
        .filter((row) => row.closest("table") === node)
        .map((row) =>
          Array.from(row.children)
            .filter((cell) => ["TH", "TD"].includes(cell.tagName))
            .map((cell) =>
              children(cell).trim().replace(/\n+/g, " ").replace(/\|/g, "\\|"),
            ),
        );
      if (!rows.length) return "";
      const width = Math.max(...rows.map((row) => row.length));
      const row = (cells: string[]) =>
        `| ${Array.from({ length: width }, (_, index) => cells[index] ?? "").join(" | ")} |`;
      return `\n\n${[row(rows[0]), row(Array(width).fill("---")), ...rows.slice(1).map(row)].join("\n")}\n\n`;
    }
    if (tag === "IMG") {
      const src = node.getAttribute("src") ?? "";
      return safeHref(src) && /^(https?:\/\/|\/api\/images\/)/i.test(src)
        ? `![${escapeText(node.getAttribute("alt") ?? "")}](${destination(src)})`
        : escapeText(node.getAttribute("alt") ?? "");
    }
    let text = children(node);
    if (tag === "A") {
      const href = node.getAttribute("href") ?? "";
      if (safeHref(href))
        text = `[${text || escapeText(href)}](${destination(href)})`;
    }
    if (tag === "BLOCKQUOTE")
      return `\n\n${text
        .trim()
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")}\n\n`;
    if (/^H[1-6]$/.test(tag))
      return `\n\n${"#".repeat(Number(tag[1]))} ${text.trim()}\n\n`;
    const weight = node.style.fontWeight;
    if (
      (["B", "STRONG"].includes(tag) &&
        weight !== "normal" &&
        weight !== "400") ||
      weight === "bold" ||
      Number.parseInt(weight, 10) >= 600
    )
      text = mark(text, "**");
    if (["I", "EM"].includes(tag) || node.style.fontStyle === "italic")
      text = mark(text, "*");
    const decoration =
      node.style.textDecoration + node.style.textDecorationLine;
    if (
      ["S", "DEL", "STRIKE"].includes(tag) ||
      decoration.includes("line-through")
    )
      text = mark(text, "~~");
    if (tag === "U" || decoration.includes("underline"))
      text = `<u>${text}</u>`;
    return blockTags.has(tag) ? `\n\n${text.trim()}\n\n` : text;
  };
  const result = children(doc.body);
  return result.includes("\n") ? result.trim() : result;
}
