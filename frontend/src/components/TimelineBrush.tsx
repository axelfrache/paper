import { useEffect, useRef, useState } from "react";
import { bin, extent, max } from "d3-array";
import { brushX } from "d3-brush";
import type { D3BrushEvent } from "d3-brush";
import { scaleLinear, scaleTime } from "d3-scale";
import { select } from "d3-selection";

type TimelineBrushProps = {
  times: number[];
  range: [number, number] | null;
  onRange: (range: [number, number] | null) => void;
};

const height = 64;
const barsHeight = 34;
const pad = 10;

function formatDay(time: number) {
  return new Date(time).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** Creation-date histogram with a d3 brush that filters the graph. */
export function TimelineBrush({ times, range, onRange }: TimelineBrushProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const brushRef = useRef<SVGGElement | null>(null);
  const brushApiRef = useRef<ReturnType<typeof brushX> | null>(null);
  const onRangeRef = useRef(onRange);
  onRangeRef.current = onRange;
  const rangeRef = useRef(range);
  rangeRef.current = range;
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);

  const [lo = 0, hi = 0] = extent(times);
  const x = scaleTime()
    .domain([lo, hi === lo ? lo + 864e5 : hi])
    .range([pad, Math.max(pad + 1, width - pad)]);
  const bins = bin()
    .domain([+x.domain()[0], +x.domain()[1]])
    .thresholds(x.ticks(Math.max(4, Math.floor(width / 14))).map(Number))(
    times,
  );
  const y = scaleLinear()
    .domain([0, max(bins, (item) => item.length) ?? 1])
    .range([0, barsHeight]);

  useEffect(() => {
    const g = brushRef.current;
    if (!g || width < 40) return;
    const brush = brushX()
      .extent([
        [pad, 2],
        [width - pad, barsHeight + 4],
      ])
      .on("end", (event: D3BrushEvent<unknown>) => {
        if (!event.sourceEvent) return;
        const selection = event.selection as [number, number] | null;
        onRangeRef.current(
          selection ? [+x.invert(selection[0]), +x.invert(selection[1])] : null,
        );
      });
    brushApiRef.current = brush;
    // @types/d3-brush expects d3-transition's Selection augmentation; runtime is fine.
    const call = brush as unknown as (
      selection: ReturnType<typeof select<SVGGElement, unknown>>,
    ) => void;
    const selection = select(g).call(call);
    const current = rangeRef.current;
    brush.move(
      selection as never,
      current ? [x(current[0]), x(current[1])] : null,
    );
    return () => {
      selection.on(".brush", null).selectAll("*").remove();
    };
    // x is derived from these values; the brush only rebuilds when they move.
  }, [width, lo, hi]);

  return (
    <div className="timeline-brush">
      <div className="timeline-brush-status">
        <span>
          {range
            ? `${formatDay(range[0])} – ${formatDay(range[1])}`
            : "Drag across the timeline to filter by creation date"}
        </span>
        {range && (
          <button
            type="button"
            onClick={() => {
              if (brushRef.current && brushApiRef.current)
                brushApiRef.current.move(
                  select(brushRef.current) as never,
                  null,
                );
              onRange(null);
            }}
          >
            Clear
          </button>
        )}
      </div>
      <svg ref={svgRef} height={height} aria-label="Notes created over time">
        {width > 0 && (
          <>
            <g className="timeline-bars">
              {bins.map((item) => (
                <rect
                  key={item.x0}
                  x={x(item.x0 ?? 0) + 0.5}
                  width={Math.max(0, x(item.x1 ?? 0) - x(item.x0 ?? 0) - 1)}
                  y={barsHeight + 4 - y(item.length)}
                  height={y(item.length)}
                >
                  <title>{`${item.length} notes from ${formatDay(item.x0 ?? 0)}`}</title>
                </rect>
              ))}
            </g>
            <g className="timeline-axis">
              {x.ticks(Math.max(2, Math.floor(width / 90))).map((tick) => (
                <text
                  key={+tick}
                  x={x(tick)}
                  y={height - 6}
                  textAnchor="middle"
                >
                  {tick.toLocaleDateString(undefined, {
                    month: "short",
                    year: "2-digit",
                  })}
                </text>
              ))}
            </g>
            <g ref={brushRef} />
          </>
        )}
      </svg>
    </div>
  );
}
