import { useEffect, useMemo, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
} from "d3-force";
import type { ForceLink, Simulation, SimulationNodeDatum } from "d3-force";
import { extent } from "d3-array";
import { scaleSqrt, scaleTime } from "d3-scale";
import type { ScaleTime } from "d3-scale";
import { select } from "d3-selection";
import { zoom, zoomIdentity } from "d3-zoom";
import type { D3ZoomEvent, ZoomBehavior } from "d3-zoom";
import {
  CalendarRange,
  Sparkles,
  Crosshair,
  Group,
  Maximize,
  Minimize,
  Minus,
  PanelLeftOpen,
  Plus,
  Scan,
} from "lucide-react";
import { GraphExplorerControls } from "./GraphExplorerControls";
import { TimelineBrush } from "./TimelineBrush";
import {
  defaultGraphFilters,
  graphNeighbors,
  neighborhood,
  visibleGraphIds,
} from "../lib/graphExploration";
import { folderColors } from "./FolderDialog";
import { folderIslands } from "../lib/folderIslands";
import type { Point } from "../lib/folderIslands";
import { buildNoteGraph, colorForTag } from "../lib/noteGraph";
import type { NoteGraphNode } from "../lib/noteGraph";
import {
  buildRelatedNotes,
  relatedReason,
  similarityEdges,
} from "../lib/relatedNotes";
import type { SimilarityEdge } from "../lib/relatedNotes";
import type { Folder, Note } from "../types/note";

type SimNode = NoteGraphNode &
  SimulationNodeDatum & { homeX?: number; homeY?: number };
type SimLink = {
  id: string;
  related: boolean;
  source: string | SimNode;
  target: string | SimNode;
};

type GraphViewProps = {
  sidebarHidden: boolean;
  onToggleSidebar: () => void;
  notes: Note[];
  folders: Folder[];
  activeId: string | null;
  onSelect: (note: Note, extend: boolean) => void;
  onResizeStart: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizeBy: (delta: number) => void;
};

// Above this many links, SVG lines get slow: draw them on a canvas instead.
export const canvasEdgeThreshold = 1500;
const minZoom = 0.02;
const maxZoom = 3;

function edgeId(source: string, target: string) {
  return [source, target].sort().join("\u0000");
}

export function GraphView({
  sidebarHidden,
  onToggleSidebar,
  notes,
  folders,
  activeId,
  onSelect,
  onResizeStart,
  onResizeBy,
}: GraphViewProps) {
  const [filters, setFilters] = useState(defaultGraphFilters);
  const [exploredId, setExploredId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [keyboardId, setKeyboardId] = useState<string | null>(null);
  const [locateRequest, setLocateRequest] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [showRelated, setShowRelated] = useState(true);
  const [layout, setLayout] = useState<"links" | "timeline" | "similarity">(
    "links",
  );
  const [showGroups, setShowGroups] = useState(true);
  const [range, setRange] = useState<[number, number] | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  const expandButtonRef = useRef<HTMLButtonElement | null>(null);
  const sizeRef = useRef({ width: 0, height: 0 });
  const savedViewRef = useRef<{
    view: { x: number; y: number; k: number };
    size: { width: number; height: number };
  } | null>(null);
  const [colorBy, setColorBy] = useState<"folder" | "tag">("folder");
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const viewRef = useRef(view);
  viewRef.current = view;

  const svgRef = useRef<SVGSVGElement | null>(null);
  const zoomRef = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  if (!zoomRef.current)
    zoomRef.current = zoom<SVGSVGElement, unknown>()
      .scaleExtent([minZoom, maxZoom])
      .extent(function () {
        const rect = this.getBoundingClientRect();
        return [
          [0, 0],
          [rect.width, rect.height],
        ];
      })
      // Nodes keep their own pointer drag; a second finger always pinches.
      .filter((event: Event) => {
        if (event.type === "wheel") return true;
        if ((event as MouseEvent).button) return false;
        if (
          event.type === "touchstart" &&
          (event as TouchEvent).touches.length > 1
        )
          return true;
        return !(
          event.target instanceof Element && event.target.closest(".graph-node")
        );
      })
      .on("zoom", (event: D3ZoomEvent<SVGSVGElement, unknown>) => {
        if (event.sourceEvent) cancelInitialFit();
        const { x, y, k } = event.transform;
        viewRef.current = { x, y, k };
        setView(viewRef.current);
      });
  const simulationRef = useRef<Simulation<SimNode, SimLink> | null>(null);
  const nodesRef = useRef<SimNode[]>([]);
  const edgesRef = useRef<SimLink[]>([]);
  const nodeElsRef = useRef(new Map<string, SVGGElement>());
  const edgeElsRef = useRef(new Map<string, SVGLineElement>());
  const movedRef = useRef(new Map<string, Point & { key: string | null }>());
  const axisLabelsRef = useRef<SVGGElement | null>(null);
  const edgeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const signatureRef = useRef("");
  const initialFitDoneRef = useRef(false);
  const initialFitFrameRef = useRef<number | null>(null);
  const fitGraphRef = useRef<() => void>(() => {});
  fitGraphRef.current = fitGraph;
  const draggedComponentRef = useRef(new Set<string>());
  const heldNodesRef = useRef(
    new Map<
      SimNode,
      { fx: number | null | undefined; fy: number | null | undefined }
    >(),
  );
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const dragRef = useRef<{
    id: number;
    node?: SimNode;
    start: { x: number; y: number };
    moved: boolean;
  } | null>(null);

  const graph = useMemo(() => buildNoteGraph(notes), [notes]);
  const lookupById = useMemo(
    () => new Map(notes.map((note) => [note.id, note])),
    [notes],
  );

  const radiusFor = useMemo(() => {
    const degree = new Map<string, number>();
    for (const edge of graph.edges)
      for (const id of [edge.source, edge.target])
        degree.set(id, (degree.get(id) ?? 0) + 1);
    const scale = scaleSqrt()
      .domain([0, Math.max(1, ...degree.values())])
      .range([7, 15]);
    return (id: string) => scale(degree.get(id) ?? 0);
  }, [graph]);
  const times = useMemo(
    () =>
      new Map(
        notes
          .map((note) => [note.id, Date.parse(note.createdAt)] as const)
          .filter(([, time]) => Number.isFinite(time)),
      ),
    [notes],
  );
  const [minTime, maxTime] = extent(times.values());
  const timeScale = useMemo(() => {
    if (minTime == null || maxTime == null) return null;
    const width = Math.max(600, Math.sqrt(times.size) * 140);
    return scaleTime()
      .domain(
        minTime === maxTime
          ? [minTime - 864e5, maxTime + 864e5]
          : [minTime, maxTime],
      )
      .range([-width / 2, width / 2]);
  }, [minTime, maxTime, times.size]);
  const islandLayout = useMemo(() => {
    const known = new Set(folders.map((folder) => folder.id));
    const keys = new Map(
      graph.nodes.map((node) => [
        node.id,
        node.folderId && known.has(node.folderId) ? node.folderId : null,
      ]),
    );
    const grouped = new Set(keys.values()).size > 1;
    return {
      keys,
      ...folderIslands(
        grouped ? [...keys].map(([id, key]) => ({ id, key })) : [],
      ),
    };
  }, [graph, folders]);
  const useIslands =
    layout === "links" && showGroups && islandLayout.islands.length > 0;
  const islandsRef = useRef(islandLayout);
  islandsRef.current = islandLayout;
  const islandsKey = JSON.stringify([...islandLayout.slots]);
  const islandsKeyRef = useRef(islandsKey);
  const radiusRef = useRef(radiusFor);
  radiusRef.current = radiusFor;
  const timesRef = useRef(times);
  timesRef.current = times;
  const timeScaleRef = useRef<ScaleTime<number, number> | null>(timeScale);
  timeScaleRef.current = timeScale;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const groupsRef = useRef(showGroups);
  groupsRef.current = showGroups;
  const similarity = useMemo(
    () => (layout === "similarity" ? similarityEdges(notes) : []),
    [layout, notes],
  );
  const similarityRef = useRef<SimilarityEdge[]>(similarity);
  similarityRef.current = similarity;

  const suggestions = useMemo(
    () => buildRelatedNotes(notes, graph.edges),
    [notes, graph],
  );
  const relatedEdges = useMemo(
    () => (showRelated ? suggestions : []),
    [showRelated, suggestions],
  );
  const layoutGraph = useMemo(
    () => ({
      ...graph,
      edges: [...graph.edges, ...relatedEdges],
      signature: JSON.stringify([
        graph.signature,
        relatedEdges.map((edge) => edgeId(edge.source, edge.target)).sort(),
      ]),
    }),
    [graph, relatedEdges],
  );
  const neighbors = useMemo(() => graphNeighbors(layoutGraph), [layoutGraph]);
  const anchorId =
    exploredId && lookupById.has(exploredId) ? exploredId : activeId;
  const anchor = graph.nodes.find((node) => node.id === anchorId);
  const visibleIds = useMemo(() => {
    const ids = visibleGraphIds(layoutGraph, neighbors, filters, anchorId);
    if (range)
      for (const id of ids) {
        const time = times.get(id);
        if (time == null || time < range[0] || time > range[1]) ids.delete(id);
      }
    return ids;
  }, [layoutGraph, neighbors, filters, anchorId, range, times]);
  const visibleIdsRef = useRef(visibleIds);
  visibleIdsRef.current = visibleIds;
  const visibleNodes = graph.nodes.filter((node) => visibleIds.has(node.id));
  const visibleEdges = graph.edges.filter(
    (edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target),
  );
  const visibleRelatedEdges = relatedEdges.filter(
    (edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target),
  );
  const anchorSuggestions = visibleRelatedEdges.filter(
    (edge) => edge.source === anchorId || edge.target === anchorId,
  );
  const candidateHighlight = hoveredId ?? keyboardId ?? anchorId;
  const highlightedId =
    candidateHighlight && visibleIds.has(candidateHighlight)
      ? candidateHighlight
      : null;
  const relatedReasons = new Map(
    visibleRelatedEdges.flatMap((edge) =>
      edge.source === highlightedId
        ? [[edge.target, relatedReason(edge)] as const]
        : edge.target === highlightedId
          ? [[edge.source, relatedReason(edge)] as const]
          : [],
    ),
  );
  const canvasEdges = graph.edges.length > canvasEdgeThreshold;
  const highlightedIdRef = useRef(highlightedId);
  highlightedIdRef.current = highlightedId;
  const candidateDimming = hoveredId ?? keyboardId;
  const dimmingId =
    candidateDimming && visibleIds.has(candidateDimming)
      ? candidateDimming
      : null;
  const dimmingIdRef = useRef(dimmingId);
  dimmingIdRef.current = dimmingId;
  const litIds = useMemo(
    () => neighborhood(neighbors, dimmingId, 1),
    [neighbors, dimmingId],
  );

  useEffect(() => {
    setExploredId(null);
  }, [activeId]);
  useEffect(() => {
    cancelGesture();
  }, [visibleIds]);
  useEffect(() => {
    if (!locateRequest || !visibleIds.has(locateRequest)) return;
    centerNode(locateRequest);
    focusNode(locateRequest);
    setLocateRequest(null);
  }, [locateRequest, visibleIds]);

  function selectGraphNote(note: Note) {
    setExploredId(note.id);
    onSelect(note, false);
  }

  useEffect(() => {
    const sim = forceSimulation<SimNode>([])
      .velocityDecay(0.55)
      .on("tick", () => {
        for (const node of nodesRef.current) {
          const el = nodeElsRef.current.get(node.id);
          if (el && node.x != null && node.y != null) {
            el.setAttribute("transform", `translate(${node.x},${node.y})`);
          }
        }
        for (const edge of edgesRef.current) {
          const el = edgeElsRef.current.get(edge.id);
          const source = edge.source as SimNode;
          const target = edge.target as SimNode;
          if (
            el &&
            source.x != null &&
            source.y != null &&
            target.x != null &&
            target.y != null
          ) {
            el.setAttribute("x1", String(source.x));
            el.setAttribute("y1", String(source.y));
            el.setAttribute("x2", String(target.x));
            el.setAttribute("y2", String(target.y));
          }
        }
        updateOverlays();
      });
    simulationRef.current = sim;
    updatePositionForces();
    return () => {
      if (initialFitFrameRef.current !== null) {
        cancelAnimationFrame(initialFitFrameRef.current);
        initialFitFrameRef.current = null;
      }
      sim.stop();
      simulationRef.current = null;
      signatureRef.current = "";
    };
  }, []);

  useEffect(() => {
    const metadata = new Map(layoutGraph.nodes.map((node) => [node.id, node]));
    for (const node of nodesRef.current) {
      const current = metadata.get(node.id);
      if (current) Object.assign(node, current);
    }
    if (signatureRef.current === layoutGraph.signature) return;
    cancelGesture();
    signatureRef.current = layoutGraph.signature;

    const existingById = new Map(
      nodesRef.current.map((node) => [node.id, node]),
    );
    const width = svgRef.current?.clientWidth || 600;
    const height = svgRef.current?.clientHeight || 400;
    const mergedNodes: SimNode[] = layoutGraph.nodes.map((node) => {
      const existing = existingById.get(node.id);
      if (existing) {
        existing.title = node.title;
        existing.folderId = node.folderId;
        existing.tags = node.tags;
        return existing;
      }
      const slot =
        layoutRef.current === "links" && groupsRef.current
          ? islandsRef.current.slots.get(node.id)
          : undefined;
      return {
        ...node,
        homeX: width / 2,
        homeY: height / 2,
        x: slot?.x ?? width / 2 + (Math.random() - 0.5) * 40,
        y: slot?.y ?? height / 2 + (Math.random() - 0.5) * 40,
      };
    });
    nodesRef.current = mergedNodes;
    edgesRef.current = layoutGraph.edges.map((edge) => ({
      id: edgeId(edge.source, edge.target),
      related: "score" in edge,
      source: edge.source,
      target: edge.target,
    }));

    const sim = simulationRef.current;
    if (!sim) return;
    sim.force("link", null);
    sim.nodes(mergedNodes);
    sim.force(
      "link",
      forceLink<SimNode, SimLink>(edgesRef.current)
        .id((node) => node.id)
        .distance((edge) => (edge.related ? 120 : 80))
        .strength(linkStrength)
        .iterations(2),
    );
    updatePositionForces();
    sim.alpha(0.3).restart();
    scheduleInitialFit();
  }, [layoutGraph]);

  useEffect(() => {
    const container = svgRef.current;
    if (!container) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (width <= 0 || height <= 0) return;
      const previous = sizeRef.current;
      if (previous.width !== width || previous.height !== height)
        cancelGesture();
      if (previous.width && previous.height) {
        const current = viewRef.current;
        setCamera({
          ...current,
          x: current.x + (width - previous.width) / 2,
          y: current.y + (height - previous.height) / 2,
        });
      } else {
        for (const node of nodesRef.current) {
          node.homeX = width / 2;
          node.homeY = height / 2;
        }
        updatePositionForces();
      }
      sizeRef.current = { width, height };
      scheduleInitialFit();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  function closeExpanded() {
    cancelGesture();
    const saved = savedViewRef.current;
    if (saved) {
      setCamera(saved.view);
      sizeRef.current = saved.size;
    }
    setExpanded(false);
    expandButtonRef.current?.focus();
  }

  useEffect(() => {
    if (!expanded) return;
    const section = sectionRef.current;
    if (!section) return;
    const siblings = Array.from(section.parentElement?.children ?? []).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && el !== section,
    );
    const previousInert = siblings.map((el) => el.inert);
    siblings.forEach((el) => {
      el.inert = true;
    });
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    expandButtonRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (section.querySelector(".graph-overlay[open]")) return;
      if (event.key === "Escape") {
        if (
          event.target instanceof HTMLInputElement &&
          event.target.type === "search" &&
          section.querySelector(".graph-search-results")
        )
          return;
        event.preventDefault();
        event.stopImmediatePropagation();
        closeExpanded();
      } else if (event.key === "Tab") {
        const buttons = Array.from(
          section.querySelectorAll<HTMLElement | SVGElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), summary, [tabindex="0"]',
          ),
        );
        const first = buttons[0];
        const last = buttons[buttons.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      siblings.forEach((el, index) => {
        el.inert = previousInert[index];
      });
      document.body.style.overflow = previousOverflow;
    };
  }, [expanded]);

  function cancelInitialFit() {
    initialFitDoneRef.current = true;
    if (initialFitFrameRef.current !== null) {
      cancelAnimationFrame(initialFitFrameRef.current);
      initialFitFrameRef.current = null;
    }
  }

  function scheduleInitialFit() {
    if (
      initialFitDoneRef.current ||
      initialFitFrameRef.current !== null ||
      !nodesRef.current.length ||
      !sizeRef.current.width ||
      !sizeRef.current.height
    )
      return;
    initialFitFrameRef.current = requestAnimationFrame(() => {
      initialFitFrameRef.current = null;
      const rect = svgRef.current?.getBoundingClientRect();
      if (!rect?.width || !rect.height || !nodesRef.current.length) return;
      simulationRef.current?.stop().tick(120);
      fitGraphRef.current();
    });
  }

  function zoomTo(scale: number, anchor?: { x: number; y: number }) {
    cancelInitialFit();
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return;
    const point = anchor ?? { x: rect.width / 2, y: rect.height / 2 };
    const current = viewRef.current;
    const k = Math.min(maxZoom, Math.max(minZoom, scale));
    const next = {
      x: point.x - ((point.x - current.x) * k) / current.k,
      y: point.y - ((point.y - current.y) * k) / current.k,
      k,
    };
    setCamera(next);
  }

  function fitGraph() {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect?.width || !rect.height || !nodesRef.current.length) return;
    cancelInitialFit();
    const sim = simulationRef.current;
    sim?.stop();
    sim?.on("tick")?.call(sim);
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    for (const node of nodesRef.current) {
      if (!visibleIds.has(node.id)) continue;
      if (node.x == null || node.y == null) continue;
      const el = nodeElsRef.current.get(node.id);
      const box = el?.getBBox();
      left = Math.min(left, node.x + (box?.x ?? -12));
      right = Math.max(right, node.x + (box ? box.x + box.width : 12));
      top = Math.min(top, node.y + (box?.y ?? -12));
      bottom = Math.max(bottom, node.y + (box ? box.y + box.height : 26));
    }
    if (!Number.isFinite(left)) return;
    if (islandsActive()) {
      const { islands, keys } = islandsRef.current;
      const shown = new Set([...visibleIds].map((id) => keys.get(id)));
      for (const island of islands) {
        if (!shown.has(island.key)) continue;
        left = Math.min(left, island.x - island.r);
        right = Math.max(right, island.x + island.r);
        top = Math.min(top, island.y - island.r - 24);
        bottom = Math.max(bottom, island.y + island.r);
      }
    }
    const k = Math.min(
      maxZoom,
      Math.max(
        0.001,
        Math.min(
          Math.max(1, rect.width - 64) / Math.max(1, right - left),
          Math.max(1, rect.height - 64) / Math.max(1, bottom - top),
        ),
      ),
    );
    const next = {
      x: rect.width / 2 - ((left + right) / 2) * k,
      y: rect.height / 2 - ((top + bottom) / 2) * k,
      k,
    };
    setCamera(next);
  }

  function centerActive() {
    if (activeId) centerNode(activeId);
  }

  function centerNode(id: string) {
    if (!visibleIds.has(id)) return;
    const node = nodesRef.current.find((candidate) => candidate.id === id);
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || node?.x == null || node.y == null) return;
    const k = viewRef.current.k;
    const next = {
      x: rect.width / 2 - node.x * k,
      y: rect.height / 2 - node.y * k,
      k,
    };
    setCamera(next);
  }

  function registerNodeEl(id: string, el: SVGGElement | null) {
    if (el) nodeElsRef.current.set(id, el);
    else nodeElsRef.current.delete(id);
  }

  function registerEdgeEl(id: string, el: SVGLineElement | null) {
    if (el) edgeElsRef.current.set(id, el);
    else edgeElsRef.current.delete(id);
  }

  function colorFor(node: NoteGraphNode) {
    if (colorBy === "folder") {
      const folder = folders.find(
        (candidate) => candidate.id === node.folderId,
      );
      return folder
        ? (folderColors[folder.color] ?? folderColors.slate)
        : folderColors.slate;
    }
    const tag = node.tags[0];
    return tag ? colorForTag(tag) : folderColors.slate;
  }

  function clientToGraphPoint(clientX: number, clientY: number) {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    const { x, y, k } = viewRef.current;
    return {
      x: (clientX - rect.left - x) / k,
      y: (clientY - rect.top - y) / k,
    };
  }

  function setCamera(next: { x: number; y: number; k: number }) {
    const svg = svgRef.current;
    if (svg && zoomRef.current)
      zoomRef.current.transform(
        select(svg) as never,
        zoomIdentity.translate(next.x, next.y).scale(next.k),
      );
    else {
      viewRef.current = next;
      setView(next);
    }
  }

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !zoomRef.current) return;
    // @types/d3-zoom expects d3-transition's Selection augmentation; runtime is fine.
    const selection = select(svg).call(zoomRef.current as never);
    return () => {
      selection.on(".zoom", null);
    };
  }, []);

  function islandsActive() {
    return (
      layoutRef.current === "links" &&
      groupsRef.current &&
      islandsRef.current.islands.length > 0
    );
  }

  function islandOf(id: string) {
    const { islands, keys } = islandsRef.current;
    return islands.find((island) => island.key === keys.get(id));
  }

  function islandTarget(id: string): Point {
    const island = islandOf(id);
    const moved = movedRef.current.get(id);
    if (island && moved && moved.key === island.key)
      return { x: island.x + moved.x, y: island.y + moved.y };
    return islandsRef.current.slots.get(id) ?? { x: 0, y: 0 };
  }

  function updatePositionForces() {
    const sim = simulationRef.current;
    if (!sim) return;
    const dragged = (node: SimNode) => draggedComponentRef.current.has(node.id);
    const strength = (node: SimNode) => (dragged(node) ? 0 : 0.035);
    const islands = islandsActive();
    const scale =
      layoutRef.current === "timeline" ? timeScaleRef.current : null;
    sim.force(
      "charge",
      islands ? null : forceManyBody<SimNode>().strength(-100).distanceMax(220),
    );
    sim.force(
      "collide",
      islands
        ? null
        : forceCollide<SimNode>((node) => radiusRef.current(node.id) + 18),
    );
    if (islands) {
      const slotStrength = (node: SimNode) => (dragged(node) ? 0 : 0.35);
      sim.force(
        "x",
        forceX<SimNode>((node) => islandTarget(node.id).x).strength(
          slotStrength,
        ),
      );
      sim.force(
        "y",
        forceY<SimNode>((node) => islandTarget(node.id).y).strength(
          slotStrength,
        ),
      );
    } else {
      if (scale) {
        const cx = sizeRef.current.width / 2;
        const timeOf = (node: SimNode) => timesRef.current.get(node.id);
        sim.force(
          "x",
          forceX<SimNode>((node) => {
            const time = timeOf(node);
            return time == null ? cx : cx + scale(time);
          }).strength((node) =>
            dragged(node) ? 0 : timeOf(node) == null ? 0.02 : 0.5,
          ),
        );
      } else
        sim.force(
          "x",
          forceX<SimNode>((node) => node.homeX ?? 0).strength(strength),
        );
      sim.force(
        "y",
        forceY<SimNode>((node) => node.homeY ?? 0).strength(
          scale ? (node) => (dragged(node) ? 0 : 0.06) : strength,
        ),
      );
    }
    // Only the free link layout lets wikilinks move notes (see linkStrength).
    (sim.force("link") as ForceLink<SimNode, SimLink> | undefined)?.strength(
      linkStrength,
    );
    const ids = new Set(nodesRef.current.map((node) => node.id));
    sim.force(
      "similar",
      layoutRef.current === "similarity"
        ? forceLink<
            SimNode,
            SimilarityEdge & {
              source: string | SimNode;
              target: string | SimNode;
            }
          >(
            similarityRef.current
              .filter((edge) => ids.has(edge.source) && ids.has(edge.target))
              .map((edge) => ({ ...edge })),
          )
            .id((node) => node.id)
            .distance((edge) => 40 + 110 * (1 - edge.score))
            .strength((edge) => 0.1 + 0.6 * edge.score)
        : null,
    );
  }

  function linkStrength(edge: SimLink) {
    // Suggestions are only drawn; dates, wording or folders drive other layouts.
    if (edge.related || islandsActive()) return 0;
    return layoutRef.current === "links" ? 0.65 : 0.02;
  }

  function drawCanvasEdges() {
    const canvas = edgeCanvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const { width, height } = sizeRef.current;
    const ratio = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    const { x, y, k } = viewRef.current;
    context.setTransform(ratio * k, 0, 0, ratio * k, ratio * x, ratio * y);
    const styles = getComputedStyle(canvas);
    const highlighted = highlightedIdRef.current;
    const visible = visibleIdsRef.current;
    for (const pass of ["normal", "highlighted"] as const) {
      context.beginPath();
      for (const edge of edgesRef.current) {
        if (edge.related) continue;
        const source = edge.source as SimNode;
        const target = edge.target as SimNode;
        if (!visible.has(source.id) || !visible.has(target.id)) continue;
        const touches =
          highlighted != null &&
          (source.id === highlighted || target.id === highlighted);
        if (touches !== (pass === "highlighted")) continue;
        context.moveTo(source.x ?? 0, source.y ?? 0);
        context.lineTo(target.x ?? 0, target.y ?? 0);
      }
      context.lineWidth = (pass === "highlighted" ? 1.5 : 1) / k;
      context.strokeStyle = styles.getPropertyValue(
        pass === "highlighted" ? "--accent" : "--line",
      );
      context.globalAlpha =
        pass === "normal" && dimmingIdRef.current ? 0.25 : 1;
      context.stroke();
    }
  }

  function updateOverlays() {
    if (edgeCanvasRef.current) drawCanvasEdges();
    if (axisLabelsRef.current) {
      let top = Infinity;
      for (const node of nodesRef.current)
        if (node.y != null && visibleIdsRef.current.has(node.id))
          top = Math.min(top, node.y);
      if (Number.isFinite(top))
        axisLabelsRef.current.setAttribute(
          "transform",
          `translate(0,${top - 40})`,
        );
    }
  }

  // Settle the new layout off-screen to fit the camera, then animate into it.
  function relayout() {
    const sim = simulationRef.current;
    if (!sim || !nodesRef.current.length) return;
    cancelGesture();
    if (layoutRef.current !== "timeline")
      for (const node of nodesRef.current) {
        node.homeX = sizeRef.current.width / 2;
        node.homeY = sizeRef.current.height / 2;
      }
    else
      for (const node of nodesRef.current)
        node.homeY = sizeRef.current.height / 2;
    updatePositionForces();
    const start = nodesRef.current.map((node) => [node.x, node.y] as const);
    sim.stop().alpha(0.8).tick(240);
    fitGraph();
    nodesRef.current.forEach((node, index) => {
      [node.x, node.y] = start[index];
      node.vx = node.vy = 0;
    });
    sim.on("tick")?.call(sim);
    sim.alpha(0.8).restart();
  }

  const layoutModeKey = `${layout}:${showGroups}`;
  const layoutModeRef = useRef(layoutModeKey);
  useEffect(() => {
    if (layoutModeRef.current === layoutModeKey) return;
    layoutModeRef.current = layoutModeKey;
    relayout();
  }, [layoutModeKey]);
  useEffect(() => {
    if (layout === "similarity") updatePositionForces();
  }, [similarity]);
  useEffect(() => {
    if (islandsKeyRef.current === islandsKey) return;
    islandsKeyRef.current = islandsKey;
    updatePositionForces();
    simulationRef.current?.alpha(0.3).restart();
  }, [islandsKey]);
  useEffect(() => {
    updateOverlays();
  });

  function beginNodeDrag(node: SimNode) {
    const component = new Set<string>([node.id]);
    const queue = [node.id];
    for (let index = 0; !islandsActive() && index < queue.length; index++) {
      for (const id of neighbors.get(queue[index]) ?? []) {
        if (!component.has(id)) {
          component.add(id);
          queue.push(id);
        }
      }
    }
    draggedComponentRef.current = component;
    for (const current of nodesRef.current) {
      current.homeX = current.x;
      current.homeY = current.y;
      current.vx = 0;
      current.vy = 0;
      if (!component.has(current.id)) {
        heldNodesRef.current.set(current, { fx: current.fx, fy: current.fy });
        current.fx = current.x;
        current.fy = current.y;
      }
    }
    updatePositionForces();
    simulationRef.current?.alpha(0.16).alphaTarget(0.12).restart();
  }

  function releaseDrag() {
    const moved = draggedComponentRef.current.size > 0;
    const node = dragRef.current?.node;
    if (node) {
      node.fx = null;
      node.fy = null;
    }
    dragRef.current = null;
    if (moved) {
      const island = node && islandsActive() ? islandOf(node.id) : undefined;
      if (island && node?.x != null && node.y != null)
        movedRef.current.set(node.id, {
          key: island.key,
          x: node.x - island.x,
          y: node.y - island.y,
        });
      for (const current of nodesRef.current) {
        if (draggedComponentRef.current.has(current.id)) {
          current.homeX = current.x;
          current.homeY = current.y;
        }
        current.vx = 0;
        current.vy = 0;
      }
      for (const [current, fixed] of heldNodesRef.current) {
        current.fx = fixed.fx;
        current.fy = fixed.fy;
      }
      heldNodesRef.current.clear();
      draggedComponentRef.current.clear();
      updatePositionForces();
    }
    simulationRef.current?.alphaTarget(0);
  }

  function cancelGesture() {
    const id = dragRef.current?.id;
    if (id != null && svgRef.current?.hasPointerCapture?.(id))
      svgRef.current.releasePointerCapture(id);
    releaseDrag();
  }

  useEffect(() => {
    window.addEventListener("blur", cancelGesture);
    return () => {
      window.removeEventListener("blur", cancelGesture);
      cancelGesture();
    };
  }, []);

  // Background pan, wheel and pinch belong to d3-zoom; pointers here only drag nodes.
  function handlePointerDown(event: ReactPointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return;
    const svg = event.currentTarget;
    if (dragRef.current) {
      cancelGesture();
      return;
    }
    const el =
      event.target instanceof Element
        ? event.target.closest<SVGGElement>(".graph-node")
        : null;
    const node = nodesRef.current.find(
      (candidate) => candidate.id === el?.dataset.noteId,
    );
    if (!el || !node) {
      svg.focus();
      return;
    }
    event.preventDefault();
    svg.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      id: event.pointerId,
      node,
      start: { x: event.clientX, y: event.clientY },
      moved: false,
    };
    el.focus();
    node.fx = node.x;
    node.fy = node.y;
  }

  function handlePointerMove(event: ReactPointerEvent<SVGSVGElement>) {
    const drag = dragRef.current;
    if (!drag?.node || drag.id !== event.pointerId) return;
    if (
      !drag.moved &&
      Math.hypot(event.clientX - drag.start.x, event.clientY - drag.start.y) > 4
    ) {
      drag.moved = true;
      beginNodeDrag(drag.node);
    }
    if (!drag.moved) return;
    let point = clientToGraphPoint(event.clientX, event.clientY);
    const island = islandsActive() ? islandOf(drag.node.id) : undefined;
    if (island) {
      const dx = point.x - island.x;
      const dy = point.y - island.y;
      const limit = island.r - radiusFor(drag.node.id) - 4;
      const ratio = Math.min(1, limit / (Math.hypot(dx, dy) || 1));
      point = { x: island.x + dx * ratio, y: island.y + dy * ratio };
    }
    drag.node.x = drag.node.fx = point.x;
    drag.node.y = drag.node.fy = point.y;
    drag.node.vx = drag.node.vy = 0;
    const sim = simulationRef.current;
    sim?.on("tick")?.call(sim);
  }

  function handlePointerUp(event: ReactPointerEvent<SVGSVGElement>) {
    const drag = dragRef.current;
    if (!drag || drag.id !== event.pointerId) return;
    const selected =
      !drag.moved &&
      Math.hypot(event.clientX - drag.start.x, event.clientY - drag.start.y) <=
        4
        ? drag.node?.id
        : undefined;
    cancelGesture();
    const note = selected ? lookupById.get(selected) : undefined;
    if (note) selectGraphNote(note);
  }

  function focusNode(id: string) {
    setFocusedId(id);
    nodeElsRef.current.get(id)?.focus();
    const node = nodesRef.current.find((item) => item.id === id);
    const rect = svgRef.current?.getBoundingClientRect();
    if (!node || node.x == null || node.y == null || !rect) return;
    const current = viewRef.current;
    const x = node.x * current.k + current.x,
      y = node.y * current.k + current.y;
    if (x < 24 || y < 24 || x > rect.width - 24 || y > rect.height - 24) {
      const next = {
        ...current,
        x: rect.width / 2 - node.x * current.k,
        y: rect.height / 2 - node.y * current.k,
      };
      setCamera(next);
    }
  }

  function handleCanvasKey(event: ReactKeyboardEvent<SVGSVGElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "+" || event.key === "=") zoomTo(viewRef.current.k * 1.2);
    else if (event.key === "-") zoomTo(viewRef.current.k / 1.2);
    else if (event.key === "0") zoomTo(1);
    else if (event.key === "Home") fitGraph();
    else if (event.key.toLowerCase() === "c") centerActive();
    else if (event.key.startsWith("Arrow")) {
      const current = viewRef.current;
      const next = {
        ...current,
        x:
          current.x +
          (event.key === "ArrowLeft"
            ? 40
            : event.key === "ArrowRight"
              ? -40
              : 0),
        y:
          current.y +
          (event.key === "ArrowUp" ? 40 : event.key === "ArrowDown" ? -40 : 0),
      };
      setCamera(next);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <section
      ref={sectionRef}
      className={`notes-column graph-view${expanded ? " is-expanded" : ""}`}
      role={expanded ? "dialog" : undefined}
      aria-modal={expanded || undefined}
      aria-label="Note graph"
      onPointerDownCapture={cancelInitialFit}
      onWheelCapture={cancelInitialFit}
      onKeyDownCapture={cancelInitialFit}
    >
      <GraphExplorerControls
        navigation={
          sidebarHidden && !expanded ? (
            <button
              className="notes-brand"
              type="button"
              aria-label="Expand navigation"
              title="Expand navigation"
              onClick={onToggleSidebar}
            >
              <img
                className="brand-lockup brand-lockup-light"
                src="/paper-lockup.svg"
                alt="Paper"
              />
              <img
                className="brand-lockup brand-lockup-dark"
                src="/paper-lockup-dark.svg"
                alt="Paper"
              />
              <PanelLeftOpen size={15} strokeWidth={1.9} />
            </button>
          ) : null
        }
        heading={
          <div className="graph-toolbar">
            <span className="graph-heading">Graph</span>
            <div
              className="graph-color-toggle"
              role="group"
              aria-label="Color by"
            >
              <button
                type="button"
                aria-pressed={colorBy === "folder"}
                onClick={() => setColorBy("folder")}
              >
                Folder
              </button>
              <button
                type="button"
                aria-pressed={colorBy === "tag"}
                onClick={() => setColorBy("tag")}
              >
                Tag
              </button>
            </div>
            <button
              className="graph-control"
              type="button"
              aria-label="Group notes by folder"
              title="Group notes by folder"
              aria-pressed={showGroups && layout === "links"}
              disabled={layout !== "links"}
              onClick={() => setShowGroups((current) => !current)}
            >
              <Group size={16} />
            </button>
            <button
              className="graph-control"
              type="button"
              aria-label="Timeline layout"
              title="Timeline layout: notes ordered by creation date"
              aria-pressed={layout === "timeline"}
              disabled={!timeScale}
              onClick={() => {
                if (layout === "timeline") setRange(null);
                setLayout(layout === "timeline" ? "links" : "timeline");
              }}
            >
              <CalendarRange size={16} />
            </button>
            <button
              className="graph-control"
              type="button"
              aria-label="Similarity map"
              title="Similarity map: notes with similar wording and tags gather"
              aria-pressed={layout === "similarity"}
              onClick={() => {
                setRange(null);
                setLayout(layout === "similarity" ? "links" : "similarity");
              }}
            >
              <Sparkles size={16} />
            </button>
            <button
              ref={expandButtonRef}
              className="graph-control"
              type="button"
              aria-label={expanded ? "Restore graph" : "Expand graph"}
              title={expanded ? "Restore graph (Esc)" : "Expand graph"}
              aria-expanded={expanded}
              onClick={() => {
                if (expanded) closeExpanded();
                else {
                  cancelGesture();
                  savedViewRef.current = {
                    view: { ...viewRef.current },
                    size: { ...sizeRef.current },
                  };
                  setExpanded(true);
                }
              }}
            >
              {expanded ? <Minimize size={16} /> : <Maximize size={16} />}
            </button>
          </div>
        }
        nodes={graph.nodes}
        folders={folders}
        filters={filters}
        onFilters={setFilters}
        onLocate={(id) => {
          setExploredId(id);
          setFilters((current) => ({
            ...defaultGraphFilters,
            depth: current.depth,
          }));
          setLocateRequest(id);
        }}
        anchor={anchor}
        visibleCount={visibleNodes.length}
        edgeCount={visibleEdges.length}
        colorBy={colorBy}
        showRelated={showRelated}
        onShowRelated={setShowRelated}
        relatedCount={visibleRelatedEdges.length}
        issues={graph.issues}
        onOpenNote={(id) => {
          const note = lookupById.get(id);
          if (note) selectGraphNote(note);
        }}
      />
      {!visibleNodes.length && (
        <div className="graph-empty" role="status">
          <strong>
            {graph.nodes.length
              ? "No notes match this view"
              : "Your graph starts with a note"}
          </strong>
          <p>
            {graph.nodes.length
              ? "Try another folder, tag or local view, or show notes without links."
              : "Create notes with shared tags or similar topics to discover connections. Use [[Note title]] for a direct reference."}
          </p>
          {!!graph.nodes.length && (
            <button
              type="button"
              onClick={() => setFilters(defaultGraphFilters)}
            >
              Show all notes
            </button>
          )}
        </div>
      )}
      <div className="graph-stage">
        {canvasEdges && (
          <canvas
            ref={edgeCanvasRef}
            className="graph-edge-canvas"
            aria-hidden="true"
          />
        )}
        <svg
          ref={svgRef}
          className="graph-canvas"
          tabIndex={0}
          role="group"
          aria-label="Note graph. Arrow keys pan, plus and minus zoom, Home fits all notes, 0 resets zoom, C centers the active note."
          onKeyDown={handleCanvasKey}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={cancelGesture}
          onLostPointerCapture={(event) => {
            if (dragRef.current?.id === event.pointerId) cancelGesture();
          }}
        >
          <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
            {useIslands && (
              <g className="graph-islands" aria-hidden="true">
                {islandLayout.islands.map((island) => {
                  const count = visibleNodes.filter(
                    (node) => islandLayout.keys.get(node.id) === island.key,
                  ).length;
                  if (!count) return null;
                  const folder = folders.find((item) => item.id === island.key);
                  const name = folder?.name ?? "No folder";
                  const color = folder
                    ? (folderColors[folder.color] ?? folderColors.slate)
                    : folderColors.slate;
                  return (
                    <g key={island.key ?? ""}>
                      {folder && (
                        <circle
                          className="graph-hull"
                          cx={island.x}
                          cy={island.y}
                          r={island.r}
                          fill={color}
                          stroke={color}
                        />
                      )}
                      <text
                        className="graph-island-label"
                        x={island.x}
                        y={island.y - island.r - 7}
                        textAnchor="middle"
                        style={{ fontSize: 11 / view.k }}
                      >
                        {name.length > 20 ? `${name.slice(0, 19)}…` : name}{" "}
                        {count}
                      </text>
                    </g>
                  );
                })}
              </g>
            )}
            {layout === "timeline" && timeScale && (
              <g className="graph-time-axis" aria-hidden="true">
                {timeScale.ticks(6).map((tick) => {
                  const x = sizeRef.current.width / 2 + timeScale(tick);
                  return <line key={+tick} x1={x} x2={x} y1={-1e4} y2={1e4} />;
                })}
                <g ref={axisLabelsRef}>
                  {timeScale.ticks(6).map((tick) => (
                    <text
                      key={+tick}
                      x={sizeRef.current.width / 2 + timeScale(tick)}
                      textAnchor="middle"
                      style={{ fontSize: 11 / view.k }}
                    >
                      {tick.toLocaleDateString(undefined, {
                        month: "short",
                        year: "numeric",
                      })}
                    </text>
                  ))}
                </g>
              </g>
            )}
            <g className="graph-related-edges">
              {relatedEdges.map((edge) => {
                const id = edgeId(edge.source, edge.target);
                return (
                  <line
                    key={id}
                    ref={(el) => registerEdgeEl(id, el)}
                    className="graph-related-edge"
                    style={{
                      display:
                        visibleIds.has(edge.source) &&
                        visibleIds.has(edge.target) &&
                        (edge.source === highlightedId ||
                          edge.target === highlightedId)
                          ? undefined
                          : "none",
                    }}
                  >
                    <title>{relatedReason(edge)}</title>
                  </line>
                );
              })}
            </g>
            <g className="graph-edges">
              {(canvasEdges ? [] : graph.edges).map((edge) => {
                const id = edgeId(edge.source, edge.target);
                return (
                  <line
                    key={id}
                    ref={(el) => registerEdgeEl(id, el)}
                    style={{
                      display:
                        visibleIds.has(edge.source) &&
                        visibleIds.has(edge.target)
                          ? undefined
                          : "none",
                    }}
                    className={`graph-edge${highlightedId && (edge.source === highlightedId || edge.target === highlightedId) ? " is-highlighted" : dimmingId ? " is-dimmed" : ""}`}
                  />
                );
              })}
            </g>
            <g className="graph-nodes">
              {graph.nodes.map((node) => {
                const priority =
                  node.id === highlightedId ||
                  node.id === activeId ||
                  node.id === anchorId;
                const title = node.title || "Untitled";
                const limit =
                  useIslands && !priority ? 18 : view.k >= 1.3 ? 50 : 28;
                return (
                  <g
                    key={node.id}
                    ref={(el) => registerNodeEl(node.id, el)}
                    style={{
                      display: visibleIds.has(node.id) ? undefined : "none",
                    }}
                    className={`graph-node${node.id === activeId ? " is-active" : ""}${node.id === anchorId ? " is-explored" : ""}${dimmingId && !litIds.has(node.id) ? " is-dimmed" : ""}`}
                    onPointerEnter={(event) => {
                      if (event.pointerType !== "touch") setHoveredId(node.id);
                    }}
                    onPointerLeave={() => setHoveredId(null)}
                    data-note-id={node.id}
                    role="button"
                    aria-label={`Open note: ${node.title || "Untitled"}`}
                    aria-current={node.id === activeId ? "true" : undefined}
                    tabIndex={
                      visibleIds.has(node.id) &&
                      node.id ===
                        (visibleIds.has(focusedId ?? "")
                          ? focusedId
                          : visibleIds.has(anchorId ?? "")
                            ? anchorId
                            : visibleNodes[0]?.id)
                        ? 0
                        : -1
                    }
                    onFocus={() => {
                      setFocusedId(node.id);
                      if (!dragRef.current) setKeyboardId(node.id);
                    }}
                    onBlur={() => setKeyboardId(null)}
                    onClick={(event) => {
                      if (event.detail === 0) {
                        const note = lookupById.get(node.id);
                        if (note) selectGraphNote(note);
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.altKey || event.ctrlKey || event.metaKey)
                        return;
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        event.stopPropagation();
                        const note = lookupById.get(node.id);
                        if (note) selectGraphNote(note);
                      } else if (
                        [
                          "ArrowLeft",
                          "ArrowRight",
                          "ArrowUp",
                          "ArrowDown",
                          "Home",
                          "End",
                        ].includes(event.key)
                      ) {
                        event.preventDefault();
                        event.stopPropagation();
                        const index = visibleNodes.findIndex(
                          (item) => item.id === node.id,
                        );
                        const next =
                          event.key === "Home"
                            ? 0
                            : event.key === "End"
                              ? visibleNodes.length - 1
                              : (index +
                                  (event.key === "ArrowLeft" ||
                                  event.key === "ArrowUp"
                                    ? -1
                                    : 1) +
                                  visibleNodes.length) %
                                visibleNodes.length;
                        focusNode(visibleNodes[next].id);
                      }
                    }}
                  >
                    <circle r={radiusFor(node.id)} fill={colorFor(node)} />
                    <title>
                      {[node.title || "Untitled", relatedReasons.get(node.id)]
                        .filter(Boolean)
                        .join(" — ")}
                    </title>
                    <text
                      className={
                        priority ? "graph-label is-priority" : "graph-label"
                      }
                      style={{
                        display:
                          priority || view.k >= (useIslands ? 1.6 : 0.7)
                            ? undefined
                            : "none",
                        fontSize: priority ? 11 / view.k : undefined,
                      }}
                      dy={
                        priority
                          ? radiusFor(node.id) + 2 + 12 / view.k
                          : radiusFor(node.id) + 12
                      }
                      textAnchor="middle"
                    >
                      {title.length > limit
                        ? title.slice(0, limit - 1) + "…"
                        : title}
                    </text>
                  </g>
                );
              })}
            </g>
          </g>
        </svg>
        {anchorSuggestions.length > 0 && (
          <details className="graph-related-panel" key={anchorId}>
            <summary>
              Related notes <span>{anchorSuggestions.length}</span>
            </summary>
            <div>
              <p>
                Suggested for <strong>{anchor?.title || "Untitled"}</strong> ·
                dotted lines
              </p>
              {anchorSuggestions.map((edge) => {
                const id = edge.source === anchorId ? edge.target : edge.source;
                const note = lookupById.get(id)!;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      selectGraphNote(note);
                      setLocateRequest(id);
                    }}
                  >
                    <strong>{note.title || "Untitled"}</strong>
                    <span>{relatedReason(edge)}</span>
                  </button>
                );
              })}
            </div>
          </details>
        )}
      </div>
      {layout === "timeline" && (
        <TimelineBrush
          times={[...times.values()]}
          range={range}
          onRange={setRange}
        />
      )}
      <div
        className="graph-navigation"
        role="group"
        aria-label="Graph navigation"
      >
        <button
          className="graph-control"
          type="button"
          aria-label="Zoom out"
          title="Zoom out"
          disabled={view.k <= minZoom}
          onClick={() => zoomTo(viewRef.current.k / 1.2)}
        >
          <Minus size={16} />
        </button>
        <button
          className="graph-control graph-zoom-value"
          type="button"
          aria-label="Reset zoom to 100%"
          title="Reset zoom to 100%"
          onClick={() => zoomTo(1)}
        >
          {Math.round(view.k * 100)}%
        </button>
        <button
          className="graph-control"
          type="button"
          aria-label="Zoom in"
          title="Zoom in"
          disabled={view.k >= maxZoom}
          onClick={() => zoomTo(viewRef.current.k * 1.2)}
        >
          <Plus size={16} />
        </button>
        <span className="graph-control-divider" />
        <button
          className="graph-control"
          type="button"
          aria-label="Fit all notes"
          title="Fit all notes"
          disabled={!visibleNodes.length}
          onClick={fitGraph}
        >
          <Scan size={16} />
        </button>
        <button
          className="graph-control"
          type="button"
          aria-label="Center active note"
          title="Center active note"
          disabled={!activeId || !visibleIds.has(activeId)}
          onClick={centerActive}
        >
          <Crosshair size={16} />
        </button>
      </div>
      {!expanded && (
        <div
          className="column-resize-handle"
          role="separator"
          aria-label="Resize graph view"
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
      )}
    </section>
  );
}
