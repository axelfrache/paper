import { useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { descending } from "d3-array";
import { chord, ribbon } from "d3-chord";
import type { Chord, ChordGroup } from "d3-chord";
import { hierarchy, treemap } from "d3-hierarchy";
import { scaleSqrt } from "d3-scale";
import { arc } from "d3-shape";
import { timeDay, timeWeek } from "d3-time";
import { PanelLeftOpen } from "lucide-react";
import { folderColors } from "./FolderDialog";
import { buildNoteGraph, colorForTag } from "../lib/noteGraph";
import type { Folder, Note } from "../types/note";

type InsightsViewProps = {
  sidebarHidden: boolean;
  onToggleSidebar: () => void;
  notes: Note[];
  folders: Folder[];
  onSelect: (note: Note, extend: boolean) => void;
  onResizeStart: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizeBy: (delta: number) => void;
};

export function InsightsView({
  sidebarHidden,
  onToggleSidebar,
  notes,
  folders,
  onSelect,
  onResizeStart,
  onResizeBy,
}: InsightsViewProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(body);
    return () => observer.disconnect();
  }, []);

  const graph = useMemo(() => buildNoteGraph(notes), [notes]);
  const linked = new Set(
    graph.edges.flatMap((edge) => [edge.source, edge.target]),
  );
  const tagCount = new Set(notes.flatMap((note) => note.tags)).size;
  const chartWidth = Math.max(0, width - 2);

  return (
    <section className="notes-column insights-view" aria-label="Insights">
      <header className="graph-toolbar">
        {sidebarHidden && (
          <button
            className="graph-control"
            type="button"
            aria-label="Expand navigation"
            title="Expand navigation"
            onClick={onToggleSidebar}
          >
            <PanelLeftOpen size={15} strokeWidth={1.9} />
          </button>
        )}
        <span className="graph-heading">Insights</span>
      </header>
      <div className="insights-body" ref={bodyRef}>
        <dl className="insights-stats">
          <div>
            <dt>Notes</dt>
            <dd>{notes.length}</dd>
          </div>
          <div>
            <dt>Links</dt>
            <dd>{graph.edges.length}</dd>
          </div>
          <div>
            <dt>Orphans</dt>
            <dd>{notes.length - linked.size}</dd>
          </div>
          <div>
            <dt>Tags</dt>
            <dd>{tagCount}</dd>
          </div>
        </dl>
        {chartWidth > 0 && (
          <>
            <ActivityHeatmap notes={notes} width={chartWidth} />
            <FolderTreemap
              notes={notes}
              folders={folders}
              width={chartWidth}
              onOpen={(note) => onSelect(note, false)}
            />
            <TagChord notes={notes} width={chartWidth} />
          </>
        )}
      </div>
      <div
        className="column-resize-handle"
        role="separator"
        aria-label="Resize insights view"
        aria-orientation="vertical"
        tabIndex={0}
        onPointerDown={onResizeStart}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            onResizeBy(event.key === "ArrowLeft" ? -10 : 10);
          }
        }}
      />
    </section>
  );
}

const cell = 11;
const step = cell + 3;
const dayLabels = ["", "Mon", "", "Wed", "", "Fri", ""];

export function activityByDay(notes: Note[]) {
  const counts = new Map<number, number>();
  for (const note of notes) {
    const days = new Set(
      [note.createdAt, note.updatedAt]
        .map((iso) => Date.parse(iso))
        .filter(Number.isFinite)
        .map((time) => +timeDay.floor(new Date(time))),
    );
    for (const day of days) counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  return counts;
}

function ActivityHeatmap({ notes, width }: { notes: Note[]; width: number }) {
  const weeks = Math.max(8, Math.min(53, Math.floor((width - 30) / step)));
  const today = timeDay.floor(new Date());
  const start = timeWeek.offset(timeWeek.floor(today), -(weeks - 1));
  const counts = activityByDay(notes);
  const days = timeDay.range(start, timeDay.offset(today, 1));
  const peak = Math.max(1, ...days.map((day) => counts.get(+day) ?? 0));
  const opacity = scaleSqrt().domain([0, peak]).range([0.2, 1]);
  const total = days.reduce((sum, day) => sum + (counts.get(+day) ?? 0), 0);

  return (
    <section className="insight-card">
      <h3>
        Activity{" "}
        <span>
          {total} notes created or edited · {weeks} weeks
        </span>
      </h3>
      <svg
        width={30 + weeks * step}
        height={18 + 7 * step}
        role="img"
        aria-label={`${total} notes created or edited in the last ${weeks} weeks`}
      >
        {dayLabels.map((label, row) =>
          label ? (
            <text
              key={row}
              className="insight-axis"
              x={0}
              y={18 + row * step + cell - 1}
            >
              {label}
            </text>
          ) : null,
        )}
        {days.map((day) => {
          const col = timeWeek.count(start, day);
          const count = counts.get(+day) ?? 0;
          return (
            <g key={+day}>
              {day.getDate() === 1 && (
                <text className="insight-axis" x={30 + col * step} y={10}>
                  {day.toLocaleDateString(undefined, { month: "short" })}
                </text>
              )}
              <rect
                className={count ? "heat-cell is-active" : "heat-cell"}
                x={30 + col * step}
                y={18 + day.getDay() * step}
                width={cell}
                height={cell}
                rx={2}
                fillOpacity={count ? opacity(count) : undefined}
              >
                <title>{`${count} note${count === 1 ? "" : "s"} · ${day.toLocaleDateString()}`}</title>
              </rect>
            </g>
          );
        })}
      </svg>
    </section>
  );
}

type TreeDatum = {
  name: string;
  color: string;
  note?: Note;
  children?: TreeDatum[];
};

function words(content: string) {
  return content.split(/\s+/).filter(Boolean).length;
}

function FolderTreemap({
  notes,
  folders,
  width,
  onOpen,
}: {
  notes: Note[];
  folders: Folder[];
  width: number;
  onOpen: (note: Note) => void;
}) {
  const height = 260;
  const groups = new Map<string | null, Note[]>();
  for (const note of notes) {
    const key = folders.some((folder) => folder.id === note.folderId)
      ? (note.folderId ?? null)
      : null;
    groups.set(key, [...(groups.get(key) ?? []), note]);
  }
  const data: TreeDatum = {
    name: "root",
    color: folderColors.slate,
    children: [...groups].map(([id, items]) => {
      const folder = folders.find((candidate) => candidate.id === id);
      const color = folder
        ? (folderColors[folder.color] ?? folderColors.slate)
        : folderColors.slate;
      return {
        name: folder?.name ?? "No folder",
        color,
        children: items.map((note) => ({ name: note.title, color, note })),
      };
    }),
  };
  const root = treemap<TreeDatum>()
    .size([width, height])
    .paddingInner(2)
    .paddingTop((node) => (node.depth === 1 ? 18 : 0))
    .round(true)(
    hierarchy(data)
      .sum((datum) =>
        datum.note ? Math.max(20, words(datum.note.content)) : 0,
      )
      .sort((a, b) => (b.value ?? 0) - (a.value ?? 0)),
  );

  return (
    <section className="insight-card">
      <h3>
        Folders <span>area = words written</span>
      </h3>
      {notes.length ? (
        <svg width={width} height={height}>
          {(root.children ?? []).map((folder) => (
            <g key={folder.data.name}>
              <rect
                className="treemap-folder"
                x={folder.x0}
                y={folder.y0}
                width={folder.x1 - folder.x0}
                height={folder.y1 - folder.y0}
                stroke={folder.data.color}
              />
              {folder.x1 - folder.x0 > 40 && (
                <text
                  className="treemap-folder-label"
                  x={folder.x0 + 5}
                  y={folder.y0 + 13}
                >
                  {folder.data.name} · {folder.children?.length ?? 0}
                </text>
              )}
            </g>
          ))}
          {root.leaves().map((leaf) => {
            const note = leaf.data.note!;
            const w = leaf.x1 - leaf.x0;
            const h = leaf.y1 - leaf.y0;
            const title = note.title || "Untitled";
            return (
              <g
                key={note.id}
                className="treemap-note"
                transform={`translate(${leaf.x0},${leaf.y0})`}
                role="button"
                tabIndex={0}
                aria-label={`Open note: ${title}`}
                onClick={() => onOpen(note)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onOpen(note);
                  }
                }}
              >
                <rect width={w} height={h} fill={leaf.data.color} rx={2} />
                {w > 50 && h > 16 && (
                  <text x={4} y={12}>
                    {title.length > w / 6.5
                      ? `${title.slice(0, Math.max(1, Math.floor(w / 6.5) - 1))}…`
                      : title}
                  </text>
                )}
                <title>{`${title} · ${words(note.content)} words`}</title>
              </g>
            );
          })}
        </svg>
      ) : (
        <p className="insight-empty">No notes yet.</p>
      )}
    </section>
  );
}

export function tagMatrix(notes: Note[], limit = 12) {
  const counts = new Map<string, number>();
  for (const note of notes)
    for (const tag of new Set(note.tags))
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
  const tags = [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([tag]) => tag);
  const index = new Map(tags.map((tag, position) => [tag, position]));
  const matrix = tags.map(() => tags.map(() => 0));
  let shared = false;
  for (const note of notes) {
    const present = [...new Set(note.tags)]
      .map((tag) => index.get(tag))
      .filter((position): position is number => position !== undefined);
    if (present.length === 1) matrix[present[0]][present[0]] += 1;
    for (const a of present)
      for (const b of present)
        if (a !== b) {
          matrix[a][b] += 1;
          shared = true;
        }
  }
  return { tags, matrix, shared };
}

function TagChord({ notes, width }: { notes: Note[]; width: number }) {
  const [hovered, setHovered] = useState<number | null>(null);
  const { tags, matrix, shared } = tagMatrix(notes);
  const size = Math.min(width, 380);
  const outer = size / 2 - 56;

  if (!shared || outer < 40)
    return (
      <section className="insight-card">
        <h3>Tag connections</h3>
        <p className="insight-empty">
          Tags appear here once several notes share more than one tag.
        </p>
      </section>
    );

  const inner = outer - 10;
  const chords = chord().padAngle(0.05).sortSubgroups(descending)(matrix);
  const arcPath = arc<ChordGroup>().innerRadius(inner).outerRadius(outer);
  const ribbonPath = ribbon<Chord, ChordGroup>().radius(inner - 1);
  const related = (item: Chord) =>
    hovered === null ||
    item.source.index === hovered ||
    item.target.index === hovered;

  return (
    <section className="insight-card">
      <h3>
        Tag connections <span>ribbon = notes sharing both tags</span>
      </h3>
      <svg
        width={size}
        height={size}
        viewBox={`${-size / 2} ${-size / 2} ${size} ${size}`}
        onPointerLeave={() => setHovered(null)}
      >
        <g className="chord-ribbons">
          {chords.map((item) => (
            <path
              key={`${item.source.index}-${item.target.index}`}
              d={ribbonPath(item) as unknown as string}
              fill={colorForTag(tags[item.source.index])}
              opacity={related(item) ? 0.6 : 0.08}
            >
              <title>
                {item.source.index === item.target.index
                  ? `#${tags[item.source.index]} alone: ${item.source.value}`
                  : `#${tags[item.source.index]} + #${tags[item.target.index]}: ${item.source.value} notes`}
              </title>
            </path>
          ))}
        </g>
        {chords.groups.map((group) => {
          const angle = (group.startAngle + group.endAngle) / 2;
          const flip = angle > Math.PI;
          return (
            <g key={group.index} onPointerEnter={() => setHovered(group.index)}>
              <path
                d={arcPath(group) ?? ""}
                fill={colorForTag(tags[group.index])}
              />
              <text
                className="chord-label"
                transform={`rotate(${(angle * 180) / Math.PI - 90}) translate(${outer + 6}) ${flip ? "rotate(180)" : ""}`}
                textAnchor={flip ? "end" : "start"}
                dy="0.35em"
              >
                #{tags[group.index]}
              </text>
              <title>{`#${tags[group.index]}`}</title>
            </g>
          );
        })}
      </svg>
    </section>
  );
}
