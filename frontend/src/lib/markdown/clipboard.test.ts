import { expect, it } from "vitest";
import { clipboardHtmlToMarkdown as convert } from "./clipboard";

it("converts headings, inline styles and links", () => {
  expect(
    convert(
      '<h2>Title</h2><p><strong>Bold</strong> <em>italic</em> <s>old</s> <u>underlined</u> <a href="https://example.com">link</a></p>',
    ),
  ).toBe(
    "## Title\n\n**Bold** *italic* ~~old~~ <u>underlined</u> [link](https://example.com)",
  );
});
it("handles styles copied from document editors", () => {
  expect(
    convert(
      '<b style="font-weight: normal"><span style="font-weight:700;font-style:italic">Hello</span></b>',
    ),
  ).toBe("***Hello***");
});
it("preserves list order and nesting", () => {
  expect(
    convert(
      '<ol start="3"><li>First<ul><li>Nested</li></ul></li><li>Second</li></ol>',
    ),
  ).toBe("3. First\n   \n   - Nested\n4. Second");
});
it("converts quotes and tables", () => {
  expect(convert("<blockquote><p>Hello</p></blockquote>")).toBe("> Hello");
  expect(
    convert(
      "<table><tr><th>Name</th><th>Value</th></tr><tr><td>A</td><td><b>B</b></td></tr></table>",
    ),
  ).toBe("| Name | Value |\n| --- | --- |\n| A | **B** |");
});
it("keeps code whitespace and chooses safe fences", () => {
  expect(
    convert(
      '<pre><code class="language-js">  const x = `hi`;\n\n\n  done();</code></pre>',
    ),
  ).toBe("```js\n  const x = `hi`;\n\n\n  done();\n```");
  expect(convert("<code>a`b</code>")).toBe("``a`b``");
});
it("drops executable markup and unsafe URLs", () => {
  expect(
    convert(
      '<script>alert(1)</script><style>body{}</style><a href="javascript:alert(1)">safe text</a><img src="javascript:alert(1)" alt="image"><iframe>hidden</iframe>',
    ),
  ).toBe("safe textimage");
});
it("keeps paragraph boundaries without multiplying blank lines", () => {
  expect(convert("<div><p>One</p>\n<p>Two<br>Three</p></div>")).toBe(
    "One\n\nTwo\nThree",
  );
});
