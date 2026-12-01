import { expect, it } from "vitest";
import { highlightLines } from "./highlight";

const kinds = (lines: string[], language: string) =>
  highlightLines(lines, language).map((tokens) => tokens.filter((token) => token.kind).map((token) => `${token.kind}:${token.text}`));

it("colors JavaScript keywords, calls, numbers, strings and comments", () => {
  expect(kinds(['let x = d3.scaleLinear().domain([0, 100]); // échelle', 'path.attr("d", ligne(true));'], "js")).toEqual([
    ["keyword:let", "function:scaleLinear", "function:domain", "number:0", "number:100", "comment:// échelle"],
    ["function:attr", 'string:"d"', "function:ligne", "literal:true"],
  ]);
});

it("carries block comments across lines and keeps every character", () => {
  const lines = ["a = 1 /* start", "still comment", "end */ return b"];
  const tokens = highlightLines(lines, "ts");
  expect(tokens.map((line) => line.map((token) => token.text).join(""))).toEqual(lines);
  expect(tokens[1]).toEqual([{ text: "still comment", kind: "comment" }]);
  expect(kinds([lines[2]], "ts")).toEqual([["keyword:return"]]);
});

it("uses each language's comments and leaves unknown languages plain", () => {
  expect(kinds(["def f(x):  # note", "    return None"], "python")).toEqual([["keyword:def", "function:f", "comment:# note"], ["keyword:return", "literal:None"]]);
  expect(kinds(["select id from notes -- all"], "sql")).toEqual([["keyword:select", "keyword:from", "comment:-- all"]]);
  expect(highlightLines(["let x = 1", ""], "")).toEqual([[{ text: "let x = 1" }], []]);
  expect(kinds(["donnée(élément)"], "js")).toEqual([["function:donnée"]]);
});
