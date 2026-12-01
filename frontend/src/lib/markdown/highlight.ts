export type CodeTokenKind = "comment" | "string" | "number" | "keyword" | "literal" | "function";
export type CodeToken = { text: string; kind?: CodeTokenKind };

type Syntax = { line: string[]; block: boolean; quotes: string; caseInsensitive?: boolean };

const cLike: Syntax = { line: ["//"], block: true, quotes: "\"'`" };
const hash: Syntax = { line: ["#"], block: false, quotes: "\"'" };
const syntaxes: Record<string, Syntax> = {
  ...Object.fromEntries(
    ["js", "jsx", "javascript", "mjs", "ts", "tsx", "typescript", "go", "java", "c", "h", "cpp", "c++", "cs", "csharp", "rust", "rs", "swift", "kotlin", "kt", "php", "scala", "dart", "json", "jsonc"].map((name) => [name, cLike]),
  ),
  ...Object.fromEntries(["py", "python", "rb", "ruby", "r", "yaml", "yml", "toml", "dockerfile", "makefile", "perl"].map((name) => [name, hash])),
  ...Object.fromEntries(["sh", "bash", "zsh", "shell", "console"].map((name) => [name, { ...hash, quotes: "\"'`" }])),
  css: { line: [], block: true, quotes: "\"'" },
  scss: cLike,
  sql: { line: ["--"], block: true, quotes: "\"'", caseInsensitive: true },
  lua: { line: ["--"], block: false, quotes: "\"'" },
};

const keywords = new Set(
  (
    "abstract and as async await break case catch chan class const continue crate def defer del delete do done elif else enum esac except export extends fallthrough fi " +
    "finally fn for from func function go goto if impl implements import in instanceof interface is lambda let loop map match mod mut new not of or package pass private " +
    "protected pub public raise range readonly return select self static struct super switch then this throw trait try type typeof use var void where while with yield " +
    "by create delete drop group having insert into join left limit on order right set table union update values"
  ).split(" "),
);
const literals = new Set("true false null undefined nil NaN Infinity None True False NULL TRUE FALSE".split(" "));

/**
 * Colors code line by line, so the editor can render each source line on its own;
 * only block comments carry state from one line to the next.
 * shortcut: a small generic tokenizer, not a grammar; adopt a real highlighter if languages need more.
 */
export function highlightLines(lines: string[], language: string): CodeToken[][] {
  const syntax = syntaxes[language.toLowerCase()];
  if (!syntax) return lines.map((line) => (line ? [{ text: line }] : []));
  let inBlock = false;
  return lines.map((line) => {
    const tokens: CodeToken[] = [];
    const push = (text: string, kind?: CodeTokenKind) => {
      const last = tokens[tokens.length - 1];
      if (last && last.kind === kind) last.text += text;
      else tokens.push(kind ? { text, kind } : { text });
    };
    let index = 0;
    while (index < line.length) {
      const rest = line.slice(index);
      if (inBlock || (syntax.block && rest.startsWith("/*"))) {
        const end = line.indexOf("*/", inBlock ? index : index + 2);
        inBlock = end < 0;
        const stop = end < 0 ? line.length : end + 2;
        push(line.slice(index, stop), "comment");
        index = stop;
        continue;
      }
      if (syntax.line.some((marker) => rest.startsWith(marker))) {
        push(rest, "comment");
        break;
      }
      const char = line[index];
      if (syntax.quotes.includes(char)) {
        let end = index + 1;
        while (end < line.length && line[end] !== char) end += line[end] === "\\" ? 2 : 1;
        push(line.slice(index, end + 1), "string");
        index = end + 1;
        continue;
      }
      const previous = line[index - 1] ?? "";
      const number = /^(?:0x[\da-f]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)/i.exec(rest);
      if (number && !/[\p{L}\p{N}_$]/u.test(previous)) {
        push(number[0], "number");
        index += number[0].length;
        continue;
      }
      const word = /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(rest)?.[0];
      if (word) {
        const call = /^\s*\(/.test(line.slice(index + word.length));
        const kind: CodeTokenKind | undefined =
          previous === "." ? (call ? "function" : undefined)
          : literals.has(word) ? "literal"
          : keywords.has(syntax.caseInsensitive ? word.toLowerCase() : word) ? "keyword"
          : call ? "function"
          : undefined;
        push(word, kind);
        index += word.length;
        continue;
      }
      push(char);
      index += 1;
    }
    return tokens;
  });
}
