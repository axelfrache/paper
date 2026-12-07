import { readAlign } from "../lib/markdown/align";
import { bulletStyle, orderedStyle } from "../lib/markdown/lists";
import { MermaidDiagram } from "./MermaidDiagram";
import { Fragment } from "react";
import type { ReactNode } from "react";
import { highlightLines } from "../lib/markdown/highlight";
import { diagramToSvgMarkup } from "../lib/diagram";
import { parseBlocks, parseInline } from "../lib/markdown/render";
import type { MarkdownBlock, MarkdownInline } from "../lib/markdown/render";

type MarkdownViewProps = {
  text: string;
  className?: string;
};

export function MarkdownView({ text, className }: MarkdownViewProps) {
  const blocks = parseBlocks(text);
  if (blocks.length === 0) {
    return null;
  }

  return (
    <div className={className ? `markdown-view ${className}` : "markdown-view"}>
      {blocks.map((block, index) => renderBlock(block, index))}
    </div>
  );
}

function renderBlock(block: MarkdownBlock, index: number) {
  if (block.type === "mermaid") {
    return <MermaidDiagram key={index} source={block.text} title={block.title} />;
  }
  if (block.type === "heading") {
    const Heading = `h${block.level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
    return <Heading key={index} style={block.align ? { textAlign: block.align } : undefined}>{renderInline(block.text)}</Heading>;
  }
  if (block.type === "paragraph") {
    return (
      <p key={index} style={block.align ? { textAlign: block.align } : undefined}>
        {renderInline(block.text)}
      </p>
    );
  }
  if (block.type === "quote") {
    return <blockquote key={index} style={block.align ? { textAlign: block.align } : undefined}>{renderInline(block.text)}</blockquote>;
  }
  if (block.type === "code") {
    return (
      <pre key={index}>
        <code>
          {highlightLines(block.text.split("\n"), block.language ?? "").map((tokens, line) => (
            <Fragment key={line}>
              {line > 0 ? "\n" : null}
              {tokens.map((token, tokenIndex) => (token.kind ? <span key={tokenIndex} className={`code-${token.kind}`}>{token.text}</span> : token.text))}
            </Fragment>
          ))}
        </code>
      </pre>
    );
  }
  if (block.type === "table") {
    const cellStyle = (column: number) => (block.align[column] ? { textAlign: block.align[column]! } : undefined);
    return (
      <div key={index} className="markdown-table">
        <table>
          <thead>
            <tr>{block.header.map((cell, column) => <th key={column} style={cellStyle(column)}>{renderInline(cell)}</th>)}</tr>
          </thead>
          <tbody>
            {block.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>{row.map((cell, column) => <td key={column} style={cellStyle(column)}>{renderInline(cell)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (block.type === "divider") {
    return <hr key={index} />;
  }
  if (block.type === "diagram") {
    return (
      <figure key={index} className="markdown-diagram-card">
        {block.diagram.title ? (
          <div className="markdown-diagram-header">
            <span className="markdown-diagram-title">{block.diagram.title}</span>
          </div>
        ) : null}
        <div dangerouslySetInnerHTML={{ __html: diagramToSvgMarkup(block.diagram, 320) }} />
      </figure>
    );
  }
  if (block.type === "ol") {
    const numbers = block.levels && itemNumbers(block.levels, block.start ?? 1);
    return (
      <ol key={index} start={block.start}>
        {block.items.map((item, itemIndex) => (
          <li key={`${item}-${itemIndex}`} style={{ textAlign: readAlign(item).align, ...nestedItemStyle(block.levels?.[itemIndex], orderedStyle) }} value={numbers?.[itemIndex]}>{renderInline(readAlign(item).text)}</li>
        ))}
      </ol>
    );
  }
  if (block.type === "tasks") {
    return (
      <ul key={index} className="markdown-tasks">
        {block.items.map((item, itemIndex) => (
          <li key={`${item.text}-${itemIndex}`} className={item.done ? "done" : ""}>
            <span>{item.done ? "☑" : "☐"}</span>
            <p style={{ textAlign: readAlign(item.text).align }}>{renderInline(readAlign(item.text).text)}</p>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <ul key={index}>
      {block.items.map((item, itemIndex) => (
        <li key={`${item}-${itemIndex}`} style={{ textAlign: readAlign(item).align, ...nestedItemStyle(block.levels?.[itemIndex], bulletStyle) }}>{renderInline(readAlign(item).text)}</li>
      ))}
    </ul>
  );
}

function renderInline(text: string): ReactNode[] {
  return parseInline(text).map(renderInlineNode);
}

function renderInlineNode(node: MarkdownInline, index: number): ReactNode {
  if (node.type === "escape") return node.text;
  if (node.type === "text") {
    return node.text;
  }
  if (node.type === "wikilink") {
    return (
      <span key={index} className="markdown-wikilink markdown-wikilink-readonly">
        {node.title}
      </span>
    );
  }
  if (node.type === "image") {
    const source = `![${node.alt}](${node.source})${node.width ? `{width=${node.width}}` : ""}`;
    return node.safe ? (
      <img
        key={index}
        src={node.href}
        alt={node.alt}
        style={node.width ? { width: `${node.width}px`, maxWidth: "100%" } : undefined}
      />
    ) : (
      <span key={index} className="markdown-link-invalid">
        {source}
      </span>
    );
  }
  if (node.type === "code") {
    return <code key={index}>{node.text}</code>;
  }
  if (node.type === "superscript") {
    return <sup key={index}>{node.text}</sup>;
  }
  if (node.type === "strong") {
    return <strong key={index}>{node.children.map(renderInlineNode)}</strong>;
  }
  if (node.type === "em") {
    return <em key={index}>{node.children.map(renderInlineNode)}</em>;
  }
  if (node.type === "strike") {
    return <s key={index}>{node.children.map(renderInlineNode)}</s>;
  }
  if (node.type === "underline") {
    return <u key={index}>{node.children.map(renderInlineNode)}</u>;
  }
  if (!node.safe) {
    return <span key={index} className="markdown-link-invalid">{node.text.map(renderInlineNode)}</span>;
  }
  return (
    <a key={index} href={node.href} target="_blank" rel="noreferrer" title={node.title}>
      {node.text.map(renderInlineNode)}
    </a>
  );
}

/** Nested items stay in one flat list, so depth is drawn per item: indent plus the level's marker style. */
function nestedItemStyle(level: number | undefined, style: (level: number) => string) {
  return level === undefined ? {} : { marginLeft: `${level * 1.5}em`, listStyleType: style(level) };
}

/** Numbers restart at 1 under each parent, like the editor's source numbering. */
function itemNumbers(levels: number[], start: number) {
  const counters: number[] = [];
  return levels.map((level) => {
    counters.length = level + 1;
    counters[level] = (counters[level] ?? (level ? 0 : start - 1)) + 1;
    return counters[level];
  });
}
