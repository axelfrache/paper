import { describe, expect, it } from "vitest";
import { createDefaultDiagram, serializeDiagramMarker } from "../diagram";
import { expandMermaid, projectMermaid } from "./mermaid";
import { readSource } from "./dom";
import { hiddenPrefixLength, renderEditableLine, renderEditableMarkdown } from "./editorRender";

function render(html: string) {
  const host = document.createElement("div");
  host.innerHTML = html;
  return host;
}

describe("editable markdown renderer", () => {
  it("renders a projected Mermaid card without exposing its source", () => {
    const source = 'Before\n```mermaid\nflowchart LR\nA["<b>One</b>"] --> B\n```\nAfter';
    const host = render(renderEditableMarkdown(projectMermaid(source).value, -1));
    const preview = host.querySelector<HTMLElement>("[data-mermaid]")!;
    expect(preview.dataset.mermaid).toBe('flowchart LR\nA["<b>One</b>"] --> B');
    expect(preview.closest("[contenteditable=false]")).not.toBeNull();
    preview.innerHTML = "<svg><text>Rendered label</text></svg>";
    expect(expandMermaid(readSource(host))).toBe(source);
    expect(host.querySelectorAll("[data-line]")).toHaveLength(3);
    expect(host.querySelector('[data-line="2"]')?.textContent).toBe("After");
  });

  it("does not preview unfinished, unknown, or nested Mermaid fences", () => {
    for (const source of ["```mermaid\nA --> B", "```iso\nA --> B\n```", "````\n```mermaid\nA --> B\n```\n````"]) {
      const host = render(renderEditableMarkdown(source, -1));
      expect(host.querySelector("[data-mermaid]")).toBeNull();
      expect(readSource(host)).toBe(source);
    }
  });

  it("renders formatted inline text", () => {
    const host = render(renderEditableMarkdown("Use **bold**, *italic*, ~~strike~~, <u>underline</u> and `code`.", -1));

    expect(host.querySelector("strong")?.textContent).toBe("bold");
    expect(host.querySelector("em")?.textContent).toBe("italic");
    expect(host.querySelector("s")?.textContent).toBe("strike");
    expect(host.querySelector("u")?.textContent).toBe("underline");
    expect(host.querySelector("code")?.textContent).toBe("code");
  });

  it("renders a superscript and hides the caret marker even while active", () => {
    const host = render(renderEditableMarkdown("2^10 items", 0));
    const marker = host.querySelector("sup")?.previousElementSibling;

    expect(host.querySelector("sup")?.textContent).toBe("10");
    expect(marker?.textContent).toBe("^");
    expect(marker?.getAttribute("style")).toContain("display:none");
    expect(readSource(host as HTMLDivElement)).toBe("2^10 items");
  });

  it("never reveals inline syntax markers, even while the line is active", () => {
    const host = render(renderEditableMarkdown("Use **bold** text.", 0));
    const marker = host.querySelector("strong")?.previousElementSibling;

    expect(marker?.textContent).toBe("**");
    expect(marker?.getAttribute("style")).toContain("display:none");
    expect(readSource(host as HTMLDivElement)).toBe("Use **bold** text.");
  });

  it("always hides the heading marker while keeping the heading styling, even while active", () => {
    const host = render(renderEditableMarkdown("# Title", 0));
    const line = host.querySelector("[data-line='0']");

    expect(line?.getAttribute("style")).toContain("font-weight:640");
    expect(line?.querySelector("span")?.getAttribute("style")).toContain("display:none");
    expect(readSource(host as HTMLDivElement)).toBe("# Title");
  });

  it("always shows the bullet decoration instead of the raw dash, even while active", () => {
    const host = render(renderEditableMarkdown("- Item", 0));
    const line = host.querySelector("[data-line='0']");

    expect(line?.querySelector("[data-deco='1']")?.textContent).toBe("•");
    expect(readSource(host as HTMLDivElement)).toBe("- Item");
  });

  it("varies list markers with nesting depth", () => {
    const decos = (source: string) =>
      [...render(renderEditableMarkdown(source, -1)).querySelectorAll("[data-line] > [data-deco='1']")].map((node) => node.textContent);

    expect(decos("- A\n  - B\n    - C")).toEqual(["•", "◦", "▪"]);
    expect(decos("2. A\n  2. B\n    2) C")).toEqual(["2.", "b.", "ii)"]);
    expect(readSource(render(renderEditableMarkdown("  2. B", 0)) as HTMLDivElement)).toBe("  2. B");
  });

  it("reveals a link's href while its line is active, so it stays editable", () => {
    const host = render(renderEditableMarkdown("[Paper](https://)", 0));
    const line = host.querySelector("[data-line='0']");
    const hrefMark = line?.querySelector("a")?.nextElementSibling;

    expect(hrefMark?.textContent).toBe("](https://)");
    expect(hrefMark?.getAttribute("style")).not.toContain("display:none");
    expect(readSource(host as HTMLDivElement)).toBe("[Paper](https://)");
  });

  it("hides a link's href once its line is no longer active", () => {
    const host = render(renderEditableMarkdown("[Paper](https://)", -1));
    const line = host.querySelector("[data-line='0']");

    expect(line?.querySelector("a")?.nextElementSibling?.getAttribute("style")).toContain("display:none");
    expect(readSource(host as HTMLDivElement)).toBe("[Paper](https://)");
  });

  it("renders safe and unsafe links", () => {
    const host = render(renderEditableMarkdown("[Paper](https://paper.home.axelfrache.com)\n[bad](javascript:alert(1))", -1));

    expect(host.querySelector("a")?.getAttribute("href")).toBe("https://paper.home.axelfrache.com");
    expect(host.querySelector(".markdown-link-invalid")?.textContent).toBe("bad");
  });

  it("renders a resolved wikilink as a clickable link to the target note", () => {
    const noteIndex = new Map([["existing note", "id-1"]]);
    const host = render(renderEditableMarkdown("See [[Existing Note]]", -1, -1, noteIndex));

    const link = host.querySelector<HTMLAnchorElement>("a[data-open-note]");
    expect(link?.dataset.openNote).toBe("id-1");
    expect(link?.textContent).toBe("Existing Note");
    expect(readSource(host as HTMLDivElement)).toBe("See [[Existing Note]]");
  });

  it("renders an unresolved wikilink as broken, without a note index", () => {
    const host = render(renderEditableMarkdown("See [[Unknown]]", -1));

    expect(host.querySelector("a[data-open-note]")).toBeNull();
    expect(host.querySelector(".markdown-wikilink-broken")?.textContent).toBe("Unknown");
    expect(readSource(host as HTMLDivElement)).toBe("See [[Unknown]]");
  });

  it("round-trips a wikilink title with internal spaces exactly", () => {
    const noteIndex = new Map([["note", "id-1"]]);
    const host = render(renderEditableMarkdown("[[ Note ]]", -1, -1, noteIndex));

    expect(readSource(host as HTMLDivElement)).toBe("[[ Note ]]");
  });

  it("escapes plain text before assigning it as HTML", () => {
    const host = render(renderEditableMarkdown("<script>alert(1)</script>", -1));

    expect(host.querySelector("script")).toBeNull();
    expect(host.textContent).toBe("<script>alert(1)</script>");
  });

  it("renders task controls as non-source decoration", () => {
    const host = render(renderEditableLine("- [x] Done **now**", false, 3));

    expect(host.querySelector("[data-check='3']")?.textContent).toBe("☑");
    expect(host.querySelector("[data-deco='1']")).not.toBeNull();
    expect(host.querySelector("strong")?.textContent).toBe("now");
  });

  it("adds no extra line after a divider, wherever it sits", () => {
    // Unlike a resource, a divider line can hold the caret, so it needs no trailing line.
    expect(render(renderEditableMarkdown("---", -1)).querySelectorAll("[data-line]")).toHaveLength(1);
    expect(render(renderEditableMarkdown("---\nAfter", -1)).querySelectorAll("[data-line]")).toHaveLength(2);
  });

  it("aligns a line and hands the marker back through readSource", () => {
    const host = render(renderEditableLine("Hello{align=center}", false, 0));

    const line = host.querySelector<HTMLElement>("[data-line='0']");
    expect(line?.style.textAlign).toBe("center");
    // Drawn without the marker, but the source round-trips it.
    expect(line?.textContent).toBe("Hello");
    expect(readSource(host as HTMLDivElement)).toBe("Hello{align=center}");
  });

  it("leaves a default-aligned line free of any marker", () => {
    const host = render(renderEditableLine("Hello", false, 0));

    expect(host.querySelector<HTMLElement>("[data-line='0']")?.style.textAlign).toBe("");
    expect(readSource(host as HTMLDivElement)).toBe("Hello");
  });

  it("renders the divider rule as a direct flex child of its line", () => {
    const host = render(renderEditableLine("---", false, 2));

    const line = host.querySelector("[data-line='2']");
    const rule = host.querySelector(".markdown-editor-divider-rule");
    // `flex: 1` only stretches the rule if it is a flex item of the line itself.
    expect(rule?.parentElement).toBe(line);
    expect(rule?.getAttribute("data-deco")).toBe("1");
    expect(readSource(host as HTMLDivElement)).toBe("---");
  });

  it("renders diagram markers as atomic resource blocks", () => {
    const marker = serializeDiagramMarker(createDefaultDiagram());
    const host = render(renderEditableMarkdown(marker, -1));

    expect(host.querySelector("[data-diagram-line='0']")).not.toBeNull();
    expect(host.querySelector("[data-diagram-edit-line='0']")).not.toBeNull();
    expect(host.querySelector("[data-resource-delete-line='0']")).not.toBeNull();
  });

  it("keeps selected diagrams atomic without exposing their source", () => {
    const marker = serializeDiagramMarker(createDefaultDiagram());
    const host = render(renderEditableMarkdown(marker, 0, 0));

    expect(host.querySelector("[data-resource-line='0']")?.classList.contains("is-selected")).toBe(true);
    expect(host.querySelector("[data-resource-line='0']")?.getAttribute("data-source")).toBe(marker);
    expect(host.textContent).not.toContain(marker);
  });

  it("renders standalone images as selectable atomic resources", () => {
    const marker = "![Architecture](/api/images/0123456789abcdef0123456789abcdef.png)";
    const host = render(renderEditableMarkdown(marker, 0, 0));

    expect(host.querySelector("[data-resource-kind='image']")?.classList.contains("is-selected")).toBe(true);
    expect(host.querySelector("img")?.getAttribute("src")).toBe("/api/images/0123456789abcdef0123456789abcdef.png");
    expect(host.querySelector("[data-resource-line='0']")?.getAttribute("data-source")).toBe(marker);
    expect(host.textContent).not.toContain(marker);
  });

  it("renders a persisted image width with a resize handle", () => {
    const marker = "![Architecture](/api/images/0123456789abcdef0123456789abcdef.png){width=640}";
    const host = render(renderEditableMarkdown(marker, -1, 0));

    expect(host.querySelector("[data-resource-surface='0']")?.getAttribute("style")).toContain("640px");
    expect(host.querySelector(".markdown-editor-image")?.classList.contains("is-resized")).toBe(true);
    expect(host.querySelector("[data-image-resize-line='0']")).not.toBeNull();
    expect(host.querySelector("[data-resource-line='0']")?.getAttribute("data-source")).toBe(marker);
  });

  it("adds an editable line after a resource at the end of the document", () => {
    const marker = "![Architecture](/api/images/0123456789abcdef0123456789abcdef.png)";
    const host = render(renderEditableMarkdown(marker, -1));

    expect(host.querySelector("[data-line='1']")?.innerHTML).toContain("<br>");
  });
});

describe("hiddenPrefixLength", () => {
  it("measures the hidden prefix of a heading", () => {
    expect(hiddenPrefixLength("## Title")).toBe("## ".length);
  });

  it("measures the hidden prefix of a checkbox before a plain bullet", () => {
    expect(hiddenPrefixLength("- [x] Done")).toBe("- [x] ".length);
  });

  it("measures the hidden prefix of a bullet", () => {
    expect(hiddenPrefixLength("- Item")).toBe("- ".length);
  });

  it("measures the hidden prefix of a blockquote", () => {
    expect(hiddenPrefixLength("> Quote")).toBe("> ".length);
  });

  it("finds no hidden prefix on a plain line", () => {
    expect(hiddenPrefixLength("Plain text")).toBe(0);
  });
});

describe("source fidelity", () => {
  it.each(["# Title", "- item", "1. item", "- [x] task", "> quote"])("retains alignment for %s", (text) => {
    const source = `${text}{align=center}`;
    expect(readSource(render(renderEditableMarkdown(source, -1)))).toBe(source);
  });
  it("renders fenced content literally and preserves its source", () => {
    const source = "````md\n# Title\n- [ ] task\n![image](/image.png)\n```\n````";
    const host = render(renderEditableMarkdown(source, 2));
    expect(host.querySelector("img, [data-check], strong")).toBeNull();
    expect(host.querySelectorAll(".markdown-editor-code")).toHaveLength(6);
    expect(readSource(host)).toBe(source);
  });
  it("preserves escapes while hiding their syntax", () => {
    const source = "\\*literal\\* and \\_text\\_";
    const host = render(renderEditableMarkdown(source, -1));
    expect(host.querySelector("em")).toBeNull();
    expect(readSource(host)).toBe(source);
  });
  it("renders images with empty alternative text", () => {
    const host = render(renderEditableMarkdown("![](/image.png)", -1));
    expect(host.querySelector("img")?.getAttribute("alt")).toBe("");
  });
});


it("renders titles as escaped text without changing the diagram's Markdown source", () => {
  const title = '<img src=x onerror="alert(1)"> & architecture';
  const marker = serializeDiagramMarker({ ...createDefaultDiagram(), title });
  const host = render(renderEditableMarkdown(marker, -1));
  expect(host.querySelector(".markdown-diagram-title-button")?.textContent).toBe(title);
  expect(host.querySelector(".markdown-diagram-title-button img")).toBeNull();
  expect(readSource(host as HTMLDivElement)).toBe(marker + "\n");
  const untitled = render(renderEditableMarkdown(serializeDiagramMarker(createDefaultDiagram()), -1));
  expect(untitled.querySelector(".markdown-diagram-title-button")?.textContent).toBe("Add a title…");
});


it("preserves multi-backtick code source without creating wikilinks", () => {
  const source = "Before ``a ` [[Literal]] b`` after [[Real]]";
  const host = render(renderEditableMarkdown(source, -1, -1, new Map([["literal", "l"], ["real", "r"]])));
  expect(host.querySelector("code")?.textContent).toBe("a ` [[Literal]] b");
  expect(host.querySelectorAll("[data-open-note]")).toHaveLength(1);
  expect(readSource(host)).toBe(source);
});


it.each([0, -1])("hides closed wikilink markers on active and inactive lines (%s)", (activeLine) => {
  const source = "See [[Existing Note]] and [[Missing]]";
  const host = render(renderEditableMarkdown(source, activeLine, -1, new Map([["existing note", "id-1"]])));
  expect(readSource(host)).toBe(source);
  const markers = [...host.querySelectorAll<HTMLElement>("[data-syntax-side]")];
  expect(markers).toHaveLength(4);
  expect(markers.every((marker) => marker.style.display === "none")).toBe(true);
  expect(host.querySelector("a")?.textContent).toBe("Existing Note");
});

describe("pasted fences and tables", () => {
  it("hides fence markers unless the caret is on them", () => {
    const source = "Intro\n```js\nlet x = 1;\n```";
    const host = render(renderEditableMarkdown(source, -1));
    const fences = [...host.querySelectorAll<HTMLElement>(".markdown-editor-code-fence")];
    expect(fences).toHaveLength(2);
    expect(fences.every((fence) => fence.querySelector<HTMLElement>("[data-syntax-mark]")?.style.display === "none")).toBe(true);
    expect(host.querySelector('[data-line="2"]')?.textContent).toBe("let x = 1;");
    expect(readSource(host)).toBe(source);
    const active = render(renderEditableMarkdown(source, 1));
    expect(active.querySelector<HTMLElement>('[data-line="1"] span')?.style.display).not.toBe("none");
    expect(readSource(active)).toBe(source);
  });

  it("renders compact GFM tables as cell rows and preserves their source", () => {
    const source = "| Échelle | Usage |\n|---|---|\n| `d3.scaleLog()` | ne doit **pas** contenir 0 |\nAfter";
    const host = render(renderEditableMarkdown(source, -1));
    const header = host.querySelector('[data-line="0"]')!;
    expect(header.classList.contains("is-header")).toBe(true);
    expect([...header.querySelectorAll(".markdown-editor-table-cell")].map((cell) => cell.querySelector("[data-syntax-mark]")?.nextSibling?.textContent)).toEqual(["Échelle", "Usage"]);
    expect(host.querySelector('[data-line="1"]')?.classList.contains("markdown-editor-table-separator")).toBe(true);
    const row = host.querySelector('[data-line="2"]')!;
    expect(row.querySelectorAll(".markdown-editor-table-cell")).toHaveLength(2);
    expect(row.querySelector("code")?.textContent).toBe("d3.scaleLog()");
    expect(row.querySelector("strong")?.textContent).toBe("pas");
    expect(host.querySelector('[data-line="3"]')?.classList.contains("markdown-editor-table-row")).toBe(false);
    expect(readSource(host)).toBe(source);
    expect(readSource(render(renderEditableMarkdown(source, 2)))).toBe(source);
  });
});

it("colors code lines in the editor without changing their source", () => {
  const source = "```js\nconst a = f(1); // c\n```\n```\nconst plain = 1;\n```";
  const host = render(renderEditableMarkdown(source, -1));
  const line = host.querySelector('[data-line="1"]')!;
  expect([...line.querySelectorAll("span")].map((span) => `${span.className}:${span.textContent}`)).toEqual([
    "code-keyword:const", "code-function:f", "code-number:1", "code-comment:// c",
  ]);
  expect(host.querySelector('[data-line="4"] span')).toBeNull();
  expect(readSource(host)).toBe(source);
});
