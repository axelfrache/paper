import { useEffect, useMemo, useState } from "react";
import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
} from "d3-force";
import type { SimulationLinkDatum, SimulationNodeDatum } from "d3-force";
import { graphNeighbors } from "../lib/graphExploration";
import { buildNoteGraph } from "../lib/noteGraph";
import type { Note } from "../types/note";

type LocalNode = SimulationNodeDatum & { id: string; depth: 0 | 1 | 2 };
type LocalLink = SimulationLinkDatum<LocalNode> & { id: string };

const maxNodes = 40;
const hiddenKey = "paper.localGraphHidden";

function readHidden() {
  try {
    return localStorage.getItem(hiddenKey) === "1";
  } catch {
    return false;
  }
}

/** Notes within two wikilink hops of the open note, laid out by d3-force. */
export function LocalGraph({
  notes,
  noteId,
  onOpenNote,
}: {
  notes: Note[];
  noteId: string;
  onOpenNote: (noteId: string) => void;
}) {
  const graph = useMemo(() => buildNoteGraph(notes), [notes]);
  const titles = new Map(notes.map((note) => [note.id, note.title]));
  const [, setFrame] = useState(0);
  const [hidden, setHidden] = useState(readHidden);

  const toggleHidden = () => {
    const next = !hidden;
    setHidden(next);
    try {
      localStorage.setItem(hiddenKey, next ? "1" : "0");
    } catch {}
  };

  // Keyed on the link signature so typing in a note does not restart physics.
  const { nodes, links } = useMemo(() => {
    const neighbors = graphNeighbors(graph);
    const first = [...(neighbors.get(noteId) ?? [])];
    const second = new Set<string>();
    for (const id of first)
      for (const next of neighbors.get(id) ?? [])
        if (next !== noteId && !first.includes(next)) second.add(next);
    const ids = [noteId, ...first, ...second].slice(0, maxNodes);
    const kept = new Set(ids);
    const nodes: LocalNode[] = ids.map((id, index) => ({
      id,
      depth: index === 0 ? 0 : index <= first.length ? 1 : 2,
      ...(index === 0 ? { fx: 0, fy: 0 } : {}),
    }));
    const links: LocalLink[] = graph.edges
      .filter((edge) => kept.has(edge.source) && kept.has(edge.target))
      .map((edge) => ({
        id: `${edge.source}\u0000${edge.target}`,
        source: edge.source,
        target: edge.target,
      }));
    return { nodes, links };
  }, [graph.signature, noteId]);

  useEffect(() => {
    if (hidden || nodes.length < 2) return;
    const sim = forceSimulation(nodes)
      .force(
        "link",
        forceLink<LocalNode, LocalLink>(links)
          .id((node) => node.id)
          .distance(55),
      )
      .force("charge", forceManyBody().strength(-180))
      .force("collide", forceCollide(18))
      .force("x", forceX(0).strength(0.05))
      .force("y", forceY(0).strength(0.12))
      .on("tick", () => setFrame((frame) => frame + 1));
    return () => {
      sim.stop();
    };
  }, [nodes, links, hidden]);

  if (nodes.length < 2) return null;

  let left = -60,
    right = 60,
    top = -40,
    bottom = 40;
  for (const node of nodes) {
    left = Math.min(left, (node.x ?? 0) - 60);
    right = Math.max(right, (node.x ?? 0) + 60);
    top = Math.min(top, (node.y ?? 0) - 20);
    bottom = Math.max(bottom, (node.y ?? 0) + 30);
  }

  return (
    <section className="local-graph" aria-label="Linked notes">
      <h3>
        <button
          type="button"
          className="local-graph-toggle"
          aria-expanded={!hidden}
          title={hidden ? "Show linked notes graph" : "Hide linked notes graph"}
          onClick={toggleHidden}
        >
          {hidden ? "▸" : "▾"} Linked notes <span>{nodes.length - 1}</span>
        </button>
      </h3>
      {hidden ? null : <svg viewBox={`${left} ${top} ${right - left} ${bottom - top}`}>
        {links.map((link) => {
          const source = link.source as LocalNode;
          const target = link.target as LocalNode;
          return (
            <line
              key={link.id}
              x1={source.x}
              y1={source.y}
              x2={target.x}
              y2={target.y}
            />
          );
        })}
        {nodes.map((node) => {
          const title = titles.get(node.id) || "Untitled";
          const open = () => onOpenNote(node.id);
          return (
            <g
              key={node.id}
              className={`local-graph-node depth-${node.depth}`}
              transform={`translate(${node.x ?? 0},${node.y ?? 0})`}
              role={node.depth ? "button" : undefined}
              tabIndex={node.depth ? 0 : undefined}
              aria-label={node.depth ? `Open note: ${title}` : undefined}
              onClick={node.depth ? open : undefined}
              onKeyDown={(event) => {
                if (
                  node.depth &&
                  (event.key === "Enter" || event.key === " ")
                ) {
                  event.preventDefault();
                  open();
                }
              }}
            >
              <circle r={node.depth === 0 ? 8 : node.depth === 1 ? 6 : 4} />
              <text dy={node.depth === 0 ? 20 : 16} textAnchor="middle">
                {title.length > 24 ? `${title.slice(0, 23)}…` : title}
              </text>
              <title>{title}</title>
            </g>
          );
        })}
      </svg>}
    </section>
  );
}
