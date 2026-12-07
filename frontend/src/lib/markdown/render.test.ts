import { describe, expect, it } from "vitest";
import { createDefaultDiagram, serializeDiagramMarker } from "../diagram";
import { isDivider, normalizeMarkdown, parseBlocks, parseInline, safeHref } from "./render";
import { safeImageSrc } from "./inline";

describe("markdown rendering parser", () => {
  it("retains Mermaid card titles separately from the graph source", () => {
    expect(parseBlocks('```mermaid title="Architecture API"\nflowchart LR\nA --> B\n```')).toEqual([
      { type: "mermaid", title: "Architecture API", text: "flowchart LR\nA --> B" },
    ]);
  });
  it("parses headings up to level three", () => {
    expect(parseBlocks("# Title\n## Section\n### Detail")).toEqual([
      { type: "heading", level: 1, text: "Title" },
      { type: "heading", level: 2, text: "Section" },
      { type: "heading", level: 3, text: "Detail" },
    ]);
  });

  it("groups adjacent paragraph lines", () => {
    expect(parseBlocks("First line\nsecond line\n\nNext")).toEqual([
      { type: "paragraph", text: "First line\nsecond line" },
      { type: "paragraph", text: "Next" },
    ]);
  });

  it("parses inline strong, emphasis and code", () => {
    expect(parseInline("Use **bold**, *italic*, ~~strike~~, <u>underline</u> and `code`.")).toEqual([
      { type: "text", text: "Use " },
      { type: "strong", children: [{ type: "text", text: "bold" }] },
      { type: "text", text: ", " },
      { type: "em", children: [{ type: "text", text: "italic" }] },
      { type: "text", text: ", " },
      { type: "strike", children: [{ type: "text", text: "strike" }] },
      { type: "text", text: ", " },
      { type: "underline", children: [{ type: "text", text: "underline" }] },
      { type: "text", text: " and " },
      { type: "code", text: "code" },
      { type: "text", text: "." },
    ]);
  });

  it("parses a superscript up to the next whitespace", () => {
    expect(parseInline("a^b end")).toEqual([
      { type: "text", text: "a" },
      { type: "superscript", text: "b" },
      { type: "text", text: " end" },
    ]);
  });

  it("parses a multi-character superscript, e.g. an exponent", () => {
    expect(parseInline("2^10 items")).toEqual([
      { type: "text", text: "2" },
      { type: "superscript", text: "10" },
      { type: "text", text: " items" },
    ]);
  });

  it("keeps a trailing or standalone caret as plain text", () => {
    expect(parseInline("a^ b")).toEqual([{ type: "text", text: "a^ b" }]);
    expect(parseInline("a^")).toEqual([{ type: "text", text: "a^" }]);
  });

  it("parses combined strong and emphasis markers", () => {
    expect(parseInline("Use ***both*** now")).toEqual([
      { type: "text", text: "Use " },
      { type: "strong", children: [{ type: "em", children: [{ type: "text", text: "both" }] }] },
      { type: "text", text: " now" },
    ]);
  });

  it("parses nested inline formatting inside links", () => {
    expect(parseInline("[**Paper** notes](https://paper.home.axelfrache.com)")).toEqual([
      {
        type: "link",
        href: "https://paper.home.axelfrache.com",
        source: "https://paper.home.axelfrache.com",
        safe: true,
        text: [
          { type: "strong", children: [{ type: "text", text: "Paper" }] },
          { type: "text", text: " notes" },
        ],
      },
    ]);
  });

  it("marks unsafe links without dropping their href", () => {
    expect(parseInline("[bad](javascript:alert(1))")).toEqual([
      {
        type: "link",
        href: "javascript:alert(1)",
        source: "javascript:alert(1)",
        safe: false,
        text: [{ type: "text", text: "bad" }],
      },
    ]);
  });

  it("parses links with parenthesized URLs", () => {
    expect(parseInline("[wiki](https://example.com/a_(b))")).toEqual([
      {
        type: "link",
        href: "https://example.com/a_(b)",
        source: "https://example.com/a_(b)",
        safe: true,
        text: [{ type: "text", text: "wiki" }],
      },
    ]);
  });

  it("parses links with optional titles", () => {
    expect(parseInline('[docs](https://example.com/docs "Read docs")')).toEqual([
      {
        type: "link",
        href: "https://example.com/docs",
        source: 'https://example.com/docs "Read docs"',
        title: "Read docs",
        safe: true,
        text: [{ type: "text", text: "docs" }],
      },
    ]);
  });

  it("keeps empty label links as plain text", () => {
    expect(parseInline("[](https://example.com)")).toEqual([
      { type: "text", text: "[](https://example.com)" },
    ]);
  });

  it("keeps malformed links as plain text", () => {
    expect(parseInline("[docs](https://example.com \"title\" trailing)")).toEqual([
      { type: "text", text: "[docs](https://example.com \"title\" trailing)" },
    ]);
  });

  it("parses a wikilink", () => {
    expect(parseInline("[[Note title]]")).toEqual([{ type: "wikilink", title: "Note title" }]);
  });

  it("parses two wikilinks separated by text", () => {
    expect(parseInline("[[A]] and [[B]]")).toEqual([
      { type: "wikilink", title: "A" },
      { type: "text", text: " and " },
      { type: "wikilink", title: "B" },
    ]);
  });

  it("does not trim a wikilink title, so the source round-trips exactly", () => {
    expect(parseInline("[[ Note ]]")).toEqual([{ type: "wikilink", title: " Note " }]);
  });

  it("keeps empty or unterminated wikilinks as plain text", () => {
    expect(parseInline("[[]]")).toEqual([{ type: "text", text: "[[]]" }]);
    expect(parseInline("[[Note")).toEqual([{ type: "text", text: "[[Note" }]);
  });

  it("still parses a regular link as a link, not a wikilink", () => {
    expect(parseInline("[docs](https://example.com)")).toEqual([
      { type: "link", href: "https://example.com", source: "https://example.com", safe: true, text: [{ type: "text", text: "docs" }] },
    ]);
  });

  it("accepts only safe href schemes and local absolute paths", () => {
    expect(safeHref("https://example.com")).toBe("https://example.com");
    expect(safeHref("http://example.com")).toBe("http://example.com");
    expect(safeHref("mailto:hello@example.com")).toBe("mailto:hello@example.com");
    expect(safeHref("tel:+33123456789")).toBe("tel:+33123456789");
    expect(safeHref("/notes/123")).toBe("/notes/123");
    expect(safeHref("//example.com")).toBe("");
    expect(safeHref("https://example.com/bad url")).toBe("");
    expect(safeHref("javascript:alert(1)")).toBe("");
  });

  it("parses uploaded images from a local Paper URL", () => {
    const url = "/api/images/0123456789abcdef0123456789abcdef.png";
    expect(parseInline(`![Architecture](${url})`)).toEqual([
      { type: "image", alt: "Architecture", href: url, source: url, safe: true },
    ]);
    expect(safeImageSrc("javascript:alert(1)")).toBe("");
    expect(safeImageSrc("//example.com/image.png")).toBe("");
  });

  it("parses a persisted image width", () => {
    const url = "/api/images/0123456789abcdef0123456789abcdef.png";
    expect(parseInline(`![Architecture](${url}){width=640}`)).toEqual([
      { type: "image", alt: "Architecture", href: url, source: url, safe: true, width: 640 },
    ]);
  });

  it("groups task list items", () => {
    expect(parseBlocks("- [ ] Write tests\n- [x] Ship parser")).toEqual([
      {
        type: "tasks",
        items: [
          { done: false, text: "Write tests" },
          { done: true, text: "Ship parser" },
        ],
      },
    ]);
  });

  it("groups unordered list items", () => {
    expect(parseBlocks("- Alpha\n* Beta\n• Gamma")).toEqual([
      { type: "ul", items: ["Alpha", "Beta", "Gamma"] },
    ]);
  });

  it("groups ordered list items", () => {
    expect(parseBlocks("1. Alpha\n2) Beta")).toEqual([
      { type: "ol", items: ["Alpha", "Beta"] },
    ]);
  });

  it("keeps nesting levels on list items", () => {
    expect(parseBlocks("1. Alpha\n  1. Sub\n    1. Deep\n2. Beta")).toEqual([
      { type: "ol", items: ["Alpha", "Sub", "Deep", "Beta"], levels: [0, 1, 2, 0] },
    ]);
    expect(parseBlocks("- Alpha\n  - Sub")).toEqual([
      { type: "ul", items: ["Alpha", "Sub"], levels: [0, 1] },
    ]);
  });

  it("parses quotes", () => {
    expect(parseBlocks("> quoted text")).toEqual([
      { type: "quote", text: "quoted text" },
    ]);
  });

  it("parses fenced code blocks", () => {
    expect(parseBlocks("Before\n```\nconst value = 1;\n```\nAfter")).toEqual([
      { type: "paragraph", text: "Before" },
      { type: "code", text: "const value = 1;" },
      { type: "paragraph", text: "After" },
    ]);
  });

  it("keeps unterminated fenced code blocks", () => {
    expect(parseBlocks("```\nopen block")).toEqual([
      { type: "code", text: "open block" },
    ]);
  });

  it("renders only complete Mermaid fences and preserves other languages as code", () => {
    expect(parseBlocks("Before\n```mermaid\nflowchart LR\n A --> B\n```\nAfter")).toEqual([
      { type: "paragraph", text: "Before" },
      { type: "mermaid", text: "flowchart LR\n A --> B" },
      { type: "paragraph", text: "After" },
    ]);
    expect(parseBlocks("```mermaid\nflowchart LR")).toEqual([
      { type: "code", language: "mermaid", text: "flowchart LR" },
    ]);
    for (const language of ["iso", "flat", "js"]) {
      expect(parseBlocks(`\`\`\`${language}\nA --> B\n\`\`\``)).toEqual([
        { type: "code", language, text: "A --> B" },
      ]);
    }
  });

  it("shares fence rules for Mermaid, including tilde, indentation, and literal nested fences", () => {
    expect(parseBlocks("  ~~~MeRmAiD\r\nflowchart LR\r\nA --> B\r\n  ~~~")).toEqual([
      { type: "mermaid", text: "flowchart LR\nA --> B" },
    ]);
    expect(parseBlocks("````text\n```mermaid\nA --> B\n```\n````")).toEqual([
      { type: "code", language: "text", text: "```mermaid\nA --> B\n```" },
    ]);
    expect(parseBlocks("```mermaid\nA --> B\n~~~")).toEqual([
      { type: "code", language: "mermaid", text: "A --> B\n~~~" },
    ]);
  });

  it("detects divider lines", () => {
    expect(isDivider("---")).toBe(true);
    expect(isDivider("  * * *")).toBe(true);
    expect(isDivider("___")).toBe(true);
    expect(isDivider("--")).toBe(false);
    expect(parseBlocks("Intro\n---\nOutro")).toEqual([
      { type: "paragraph", text: "Intro" },
      { type: "divider" },
      { type: "paragraph", text: "Outro" },
    ]);
  });

  it("parses diagram markers as diagram blocks", () => {
    const diagram = createDefaultDiagram();
    const marker = serializeDiagramMarker(diagram);
    expect(parseBlocks(marker)).toEqual([{ type: "diagram", diagram }]);
  });

  it("preserves inline hyphens", () => {
    expect(normalizeMarkdown("Summary - **Task one** - Task two")).toBe("Summary - **Task one** - Task two");
  });
});

describe("reading fidelity", () => {
  it("does not convert prose or code hyphens to lists", () => {
    expect(parseBlocks("Paris - Lyon")).toEqual([{ type: "paragraph", text: "Paris - Lyon" }]);
    expect(parseBlocks("```\nParis - Lyon\n```")).toEqual([{ type: "code", text: "Paris - Lyon" }]);
  });
  it("preserves ordered list starts and heading alignment", () => {
    expect(parseBlocks("3. Three\n4. Four")).toEqual([{ type: "ol", start: 3, items: ["Three", "Four"] }]);
    expect(parseBlocks("#### Title{align=center}")).toEqual([{ type: "heading", level: 4, text: "Title", align: "center" }]);
  });
  it("keeps shorter and mismatched fences inside code", () => {
    expect(parseBlocks("````\n```\n~~~\n````")).toEqual([{ type: "code", text: "```\n~~~" }]);
  });
});

describe("pasted course notes", () => {
  const note = [
    "## 6. Échelles (*scales*)",
    "",
    "Une échelle est une fonction : **domaine** (données) → **plage** (pixels, couleurs).",
    "",
    "```js",
    "let x = d3.scaleLinear().domain([0, 100]).range([0, 450]);",
    "x(50);   // 225",
    "```",
    "",
    "| Échelle | Usage |",
    "|---|---|",
    "| `d3.scaleLinear()` | nombre → nombre, proportionnel |",
    "| `d3.scaleLog()` | grandes plages ; le domaine ne doit **pas** contenir 0 |",
    "",
    "---",
    "- item",
  ].join("\r\n");

  it("consumes fences and renders compact GFM tables", () => {
    expect(parseBlocks(note)).toEqual([
      { type: "heading", level: 2, text: "6. Échelles (*scales*)" },
      { type: "paragraph", text: "Une échelle est une fonction : **domaine** (données) → **plage** (pixels, couleurs)." },
      { type: "code", language: "js", text: "let x = d3.scaleLinear().domain([0, 100]).range([0, 450]);\nx(50);   // 225" },
      {
        type: "table",
        align: [null, null],
        header: ["Échelle", "Usage"],
        rows: [
          ["`d3.scaleLinear()`", "nombre → nombre, proportionnel"],
          ["`d3.scaleLog()`", "grandes plages ; le domaine ne doit **pas** contenir 0"],
        ],
      },
      { type: "divider" },
      { type: "ul", items: ["item"] },
    ]);
  });

  it("supports spaced, aligned and unframed table delimiters", () => {
    expect(parseBlocks("a | b | c\n:--- | :-: | ---:\n1 | 2\nx \\| y | z | w | extra")).toEqual([
      {
        type: "table",
        align: ["left", "center", "right"],
        header: ["a", "b", "c"],
        rows: [["1", "2", ""], ["x \\| y", "z", "w"]],
      },
    ]);
    expect(parseBlocks("| a |\n| --- |\n| b |")).toEqual([{ type: "table", align: [null], header: ["a"], rows: [["b"]] }]);
  });

  it("keeps pipes without a delimiter row as paragraphs", () => {
    expect(parseBlocks("| a | b |\n| c | d |")).toEqual([{ type: "paragraph", text: "| a | b |\n| c | d |" }]);
    expect(parseBlocks("| a | b |\n|---|")).toEqual([{ type: "paragraph", text: "| a | b |\n|---|" }]);
  });
});
