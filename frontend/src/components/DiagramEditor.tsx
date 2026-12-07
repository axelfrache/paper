import { useBackLayer } from "../lib/useBackLayer";
import { registerDraftGuard } from "../lib/pwa";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Box, ChevronDown, Copy, Download, Grid3x3, Hand, Maximize, Minus, MousePointer2, Plus, Square, Trash2, Type, X, Sparkles, Wand2 } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  createDiagramEdge,
  createDiagramGroup,
  createDiagramNode,
  defaultGroupPadding,
  diagramIconForKind,
  diagramKinds,
  diagramPalette,
  diagramToLayoutPoint,
  duplicateDiagramNode,
  layoutToDiagramPoint,
  edgeLabelHalo,
  edgeLabelPlate,
  labelLines,
  layoutDiagram,
  minGroupPadding,
  pointInPolygon,
  resolveLabelBoxed,
  mergeDiagrams,
  screenToDiagramPoint,
} from "../lib/diagram";
import { guidesAt, snapToGuides, stepWithMagnet } from "../lib/diagramGuides";
import type { AlignmentGuide, GuideBox, SpacingHint } from "../lib/diagramGuides";
import { isoGridLines } from "../lib/diagramGrid";
import { generateAI } from "../lib/api";
import { downloadDiagram } from "../lib/diagramExport";
import type { DiagramExportBackground, DiagramExportFormat } from "../lib/diagramExport";
import { addGeneratedDiagram, buildDiagramAdditionPrompt } from "../lib/diagramAi";
import { diagramIconCatalog, diagramIconHasPalette, diagramIconHasTones, diagramIconHref, diagramIconTones, diagramToneSwatch } from "../lib/diagramIcons";
import type {
  Diagram,
  DiagramColor,
  DiagramEdge,
  DiagramEdgeCorner,
  DiagramEdgeEnd,
  DiagramEdgeRoute,
  DiagramEdgeWidth,
  DiagramGroup,
  DiagramKind,
  DiagramLayoutGroup,
  DiagramLayoutNode,
  DiagramNode,
} from "../lib/diagram";
import type { DiagramIconKind, DiagramIconTone } from "../lib/diagramIcons";

type DiagramTool = "select" | "pan" | "arrow" | DiagramKind;

type DiagramEditorProps = {
  diagram: Diagram;
  onChange: (diagram: Diagram) => void;
  onClose: () => void;
  onSave?: () => Promise<void>;
  title?: string;
  aiEnabled?: boolean;
  /** Others in this diagram right now, with their pointer in layout coordinates. */
  peers?: Array<{ id: number; name: string; color: string; pointer: { x: number; y: number } | null }>;
  onPointer?: (pointer: { x: number; y: number } | null) => void;
};

type DiagramClipboard = {
  nodes: DiagramNode[];
  edges: DiagramEdge[];
};

type SelectionBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

const tools: Array<{ id: DiagramTool; label: string; icon: LucideIcon }> = [
  { id: "select", label: "Select", icon: MousePointer2 },
  { id: "pan", label: "Move canvas", icon: Hand },
  { id: "arrow", label: "Arrow", icon: ArrowRight },
];

type ElementCatalogItem = {
  id: DiagramKind;
  label: string;
  group: string;
  icon?: LucideIcon;
  iconKind?: DiagramIconKind;
};

const elementCatalog: ElementCatalogItem[] = [
  { id: "box", label: "Box", group: "Shapes", icon: Square },
  { id: "text", label: "Text", group: "Shapes", icon: Type },
  ...diagramIconCatalog.map((icon) => ({ id: icon.id, label: icon.label, group: icon.group, iconKind: icon.id })),
];

const groupedElementCatalog = elementCatalog.reduce<Array<{ group: string; items: ElementCatalogItem[] }>>((groups, item) => {
  const group = groups.find((entry) => entry.group === item.group);
  if (group) {
    group.items.push(item);
  } else {
    groups.push({ group: item.group, items: [item] });
  }
  return groups;
}, []);

const colors = Object.keys(diagramPalette) as DiagramColor[];
const iconSizes = [
  { label: "S", value: 56 },
  { label: "M", value: 76 },
  { label: "L", value: 96 },
];
const boxedIconSize = { w: 150, h: 96 };
const edgeRoutes: Array<{ label: string; value: DiagramEdgeRoute }> = [
  { label: "Direct", value: "straight" },
  { label: "Curve", value: "curved" },
  { label: "Elbow", value: "orthogonal" },
  { label: "Iso", value: "iso" },
];
const edgeCorners: Array<{ label: string; value: DiagramEdgeCorner }> = [
  { label: "Square", value: "square" },
  { label: "Round", value: "rounded" },
];
const edgeWidths: Array<{ label: string; value: DiagramEdgeWidth }> = [
  { label: "Thin", value: "thin" },
  { label: "Medium", value: "medium" },
  { label: "Thick", value: "thick" },
];
const edgeEnds: Array<{ label: string; start?: DiagramEdgeEnd; end?: DiagramEdgeEnd }> = [
  { label: "None", end: "none" },
  { label: "End", end: "arrow" },
  { label: "Start", start: "arrow", end: "none" },
  { label: "Both", start: "arrow", end: "arrow" },
];
const minZoom = 0.25;
const maxZoom = 3;
const defaultViewport: EditorViewport = { x: -120, y: -120, width: 1040, height: 680 };

export function DiagramEditor({ diagram, onChange, onClose, onSave, title, aiEnabled = true, peers = [], onPointer }: DiagramEditorProps) {
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const dirtyRef = useRef(false);
  const closingRef = useRef(false);
  const pointerAbortRef = useRef(new AbortController());
  useEffect(() => {
    pointerAbortRef.current = new AbortController();
    return () => pointerAbortRef.current.abort();
  }, []);
  const finalizeRef = useRef<() => void>(() => {});
  useBackLayer(true, () => { void handleClose(); return false; });
  useEffect(() => registerDraftGuard(async () => finalizeRef.current(), () => dirtyRef.current, 1), []);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const aiDialogRef = useRef<HTMLDialogElement | null>(null);
  const labelInputRef = useRef<HTMLTextAreaElement | null>(null);
  const diagramRef = useRef(diagram);
  const clipboardRef = useRef<DiagramClipboard | null>(null);
  const waypointDragCleanupRef = useRef<(() => void) | null>(null);
  const layoutRef = useRef(layoutDiagram(diagram));
  const fitViewportRef = useRef(defaultViewport);
  const viewportRef = useRef(defaultViewport);
  const [tool, setTool] = useState<DiagramTool>("select");
  const [showGrid, setShowGrid] = useState(true);
  const [viewport, setViewportState] = useState(defaultViewport);
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const touchPoints = useRef(new Map<number, {clientX: number; clientY: number}>());
  const pinch = useRef<{distance: number; width: number; height: number; anchor: {x: number; y: number}} | null>(null);
  const pinching = useRef(false);

  const [liveDiagram, setLiveDiagram] = useState(diagram);
  const titleDraftRef = useRef<string | null>(null);
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const cancelTitleEditRef = useRef(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportBackground, setExportBackground] = useState<DiagramExportBackground>("white");
  const [exportBusy, setExportBusy] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [guides, setGuides] = useState<AlignmentGuide[]>([]);
  const [spacing, setSpacing] = useState<SpacingHint[]>([]);
  const nudgeCommitRef = useRef<number | null>(null);
  const nudgeFlushRef = useRef<(() => void) | null>(null);
  const [elementMenuOpen, setElementMenuOpen] = useState(false);
  const [elementMenuRendered, setElementMenuRendered] = useState(false);
  const [pendingFromId, setPendingFromId] = useState<string | null>(null);
  const [selectionBox, setSelectionBox] = useState<SelectionBox | null>(null);
  const [contextPanning, setContextPanning] = useState(false);
  const [color, setColor] = useState<DiagramColor>("blue");
  const [aiDialogOpen, setAiDialogOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const elementMenuRef = useRef<HTMLDivElement | null>(null);
  const layout = layoutDiagram(liveDiagram);
  layoutRef.current = layout;
  const selectedNode = selectedIds.length === 1 ? liveDiagram.nodes.find((node) => node.id === selectedIds[0]) ?? null : null;
  const selectedNodes = selectedIds.length ? liveDiagram.nodes.filter((node) => selectedIds.includes(node.id)) : [];
  const selectedLayoutNodes = selectedIds.length ? layout.nodes.filter((node) => selectedIds.includes(node.id)) : [];
  const groupSelectionBox = selectedLayoutNodes.length > 1 ? boundsForLayoutNodes(selectedLayoutNodes) : null;
  const selectedGroup =
    liveDiagram.groups?.find(
      (group) => group.members.length === selectedIds.length && group.members.every((id) => selectedIds.includes(id)),
    ) ?? null;
  const selectedEdge = liveDiagram.edges.find((edge) => edge.id === selectedEdgeId) ?? null;
  const edgeWaypoints = liveDiagram.mode === "iso" && selectedEdge?.route === "iso"
    ? selectedEdge.waypoints?.length ? selectedEdge.waypoints : (layout.edges.find((edge) => edge.id === selectedEdgeId)?.routePoints ?? []).slice(1, -1).map((point) => layoutToDiagramPoint("iso", point.x, point.y))
    : [];
  const selectedNodeIcon = selectedNode ? diagramIconForKind(selectedNode.kind) : null;
  const selectedNodeHasTones = liveDiagram.mode === "iso" && selectedNodeIcon !== null && diagramIconHasTones(selectedNodeIcon);
  const selectedNodeHasPalette = liveDiagram.mode === "iso" && selectedNodeIcon !== null && diagramIconHasPalette(selectedNodeIcon);
  const selectedNodeBoxed = selectedNode?.boxed === true;
  const showToneSwatches = selectedNodeHasTones && !selectedNodeBoxed;
  const colorAffectsSelectedNode =
    selectedNode !== null && (liveDiagram.mode === "flat" || selectedNodeIcon === null || selectedNodeBoxed || selectedNodeHasPalette);
  const showNodePalette = showToneSwatches || colorAffectsSelectedNode;
  const zoom = fitViewportRef.current.width / viewport.width;
  const gridLines = liveDiagram.mode === "iso" && showGrid ? isoGridLines(viewport) : [];

  const baseRef = useRef(diagram);
  useEffect(() => {
    // Others' edits can arrive while ours are not committed yet (a drag, a label): merge, ours winning.
    const next = dirtyRef.current ? mergeDiagrams(baseRef.current, [diagram, diagramRef.current]) : diagram;
    baseRef.current = diagram;
    diagramRef.current = next;
    setLiveDiagram(next);
  }, [diagram]);

  useEffect(() => () => waypointDragCleanupRef.current?.(), []);

  // Touch-action alone isn't enough on some mobile browsers: a pinch that strays onto the
  // toolbar/inspector chrome can still fall through to the browser's own page-zoom gesture.
  // Locking the viewport's scale while the editor is open hands pinch entirely to our own
  // zoom handling, and the previous viewport is restored so the rest of the app (reading
  // notes) keeps normal pinch-to-zoom-to-read-text.
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    if (!meta) {
      return;
    }
    const previous = meta.content;
    meta.content = `${previous}, maximum-scale=1, user-scalable=no`;
    return () => {
      meta.content = previous;
    };
  }, []);

  useEffect(() => {
    if (!elementMenuOpen) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!elementMenuRef.current?.contains(event.target as Node)) {
        setElementMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [elementMenuOpen]);

  useEffect(() => {
    if (!editingId) {
      return;
    }
    window.requestAnimationFrame(() => {
      const input = labelInputRef.current;
      input?.focus();
      input?.select();
    });
  }, [editingId]);

  useEffect(() => {
    const dialog = aiDialogRef.current;
    if (!dialog) {
      return;
    }
    if (aiDialogOpen && !dialog.open) {
      dialog.showModal();
    }
    if (!aiDialogOpen && dialog.open) {
      dialog.close();
    }
  }, [aiDialogOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target === titleInputRef.current) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (editingId) {
          stopInlineLabelEdit();
          return;
        }
        if (exportOpen) {
          setExportOpen(false);
          return;
        }
        handleClose();
        return;
      }
      if ((event.key === "Delete" || event.key === "Backspace") && (selectedIds.length || selectedEdgeId) && !isTypingTarget(event.target)) {
        event.preventDefault();
        deleteSelected();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "c" && selectedIds.length && !isTypingTarget(event.target)) {
        event.preventDefault();
        copySelected();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "v" && clipboardRef.current && !isTypingTarget(event.target)) {
        event.preventDefault();
        pasteClipboard();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "g" && liveDiagram.mode === "iso" && selectedIds.length > 1 && !isTypingTarget(event.target)) {
        event.preventDefault();
        groupSelected();
        return;
      }
      const nudge = nudgeVectors[event.key];
      if (nudge && selectedIds.length && !event.metaKey && !event.ctrlKey && !isTypingTarget(event.target)) {
        event.preventDefault();
        // One screen pixel, ten with Shift — the step the eye expects, whatever the zoom.
        const step = screenUnits(svgRef.current, event.shiftKey ? 10 : 1);
        nudgeSelection(nudge.x * step, nudge.y * step);
      }
    };

    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [editingId, onClose, selectedIds, selectedEdgeId, exportOpen]);

  useEffect(() => {
    return () => {
      if (nudgeCommitRef.current) {
        window.clearTimeout(nudgeCommitRef.current);
        nudgeFlushRef.current?.();
      }
    };
  }, []);

  /**
   * Moves the selection by a screen-space step, so an arrow key goes where it points in
   * both modes — in isometric that is a diagonal in the model. Holding a key repeats, so
   * the move is committed once the burst stops rather than on every repeat.
   */
  const nudgeSelection = (screenX: number, screenY: number) => {
    const svg = svgRef.current;
    const startLayout = layoutDiagram(diagramRef.current);
    const toBox = (node: { id: string; hx: number; hy: number; hw: number; hh: number }): GuideBox => ({
      id: node.id,
      x: node.hx,
      y: node.hy,
      w: node.hw,
      h: node.hh,
    });
    const movingBoxes = startLayout.nodes.filter((node) => selectedIds.includes(node.id)).map(toBox);
    const staticBoxes = startLayout.nodes.filter((node) => !selectedIds.includes(node.id)).map(toBox);
    // A tighter pull than dragging: a magnet as wide as the drag's would take several
    // presses to escape, which reads as the selection being stuck.
    const snapped = svg
      ? snapToGuides(movingBoxes, staticBoxes, screenX, screenY, screenUnits(svg, 3))
      : { dx: screenX, dy: screenY, guides: [], spacing: [] };

    const stepX = stepWithMagnet(screenX, snapped.dx);
    const stepY = stepWithMagnet(screenY, snapped.dy);
    const held = stepX === snapped.dx && stepY === snapped.dy;

    setGuides(guidesAt(movingBoxes, staticBoxes, stepX, stepY));
    setSpacing(held ? snapped.spacing : []);

    const delta = layoutToDiagramPoint(diagramRef.current.mode, stepX, stepY);
    const round = (value: number) => Math.round(value * 100) / 100;
    patchDiagram(
      (current) => ({
        ...current,
        nodes: current.nodes.map((node) =>
          selectedIds.includes(node.id) ? { ...node, x: round(node.x + delta.x), y: round(node.y + delta.y) } : node,
        ),
      }),
      { commit: false },
    );
    if (nudgeCommitRef.current) {
      window.clearTimeout(nudgeCommitRef.current);
    }
    const flush = () => {
      nudgeCommitRef.current = null;
      nudgeFlushRef.current = null;
      setGuides([]);
      setSpacing([]);
      resolveGroupMembershipAfterDrag(selectedIds);
      commitDiagram();
    };
    nudgeFlushRef.current = flush;
    nudgeCommitRef.current = window.setTimeout(flush, 400);
  };

  const flushPendingNudge = () => {
    if (nudgeCommitRef.current) {
      window.clearTimeout(nudgeCommitRef.current);
      nudgeFlushRef.current?.();
    }
  };

  const finalize = () => {
    flushPendingNudge();
    if (titleDraftRef.current !== null && !cancelTitleEditRef.current) {
      const title = titleDraftRef.current.replace(/\s+/g, " ").trim() || undefined;
      if (title !== diagramRef.current.title) {
        diagramRef.current = { ...diagramRef.current, title };
        setLiveDiagram(diagramRef.current);
        setTitleDraft(null);
        dirtyRef.current = true;
      }
    }
    if (dirtyRef.current && !commitDiagram()) throw new Error("Could not update the diagram in the note. Your edits are still open.");
  };
  finalizeRef.current = finalize;
  useEffect(() => () => {
    try { finalizeRef.current(); } catch {}
  }, []);

  const handleClose = async () => {
    if (closingRef.current) return;
    closingRef.current = true;
    setSaving(true);
    setSaveError("");
    try {
      do {
        finalize();
        if (onSave) await onSave();
      } while (dirtyRef.current);
      onClose();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Could not save. Please retry.");
    } finally {
      closingRef.current = false;
      setSaving(false);
    }
  };

  const patchDiagram = (updater: (current: Diagram) => Diagram, options?: { commit?: boolean }) => {
    const next = updater(diagramRef.current);
    diagramRef.current = next;
    dirtyRef.current = true;
    setLiveDiagram(next);
    if (options?.commit ?? true) {
      commitDiagram();
    }
  };

  const runExport = async (format: DiagramExportFormat) => {
    setExportBusy(true);
    try {
      await downloadDiagram(liveDiagram, format, liveDiagram.title || title || "diagram", {
        background: exportBackground,
        padding: 24,
        scale: 2,
      });
      setExportOpen(false);
    } finally {
      setExportBusy(false);
    }
  };

  const commitDiagram = () => {
    try {
      onChange(diagramRef.current);
      dirtyRef.current = titleDraftRef.current !== null &&
        (titleDraftRef.current.replace(/\s+/g, " ").trim() || undefined) !== diagramRef.current.title;
      setSaveError("");
      return true;
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Could not update the note.");
      return false;
    }
  };

  const setViewport = (next: EditorViewport) => {
    viewportRef.current = next;
    setViewportState(next);
  };

  const touchStart = (event: React.PointerEvent<SVGSVGElement>) => {
    if (event.pointerType !== "touch") return;
    touchPoints.current.set(event.pointerId, {clientX: event.clientX, clientY: event.clientY});
    event.currentTarget.setPointerCapture(event.pointerId);
    if (touchPoints.current.size === 2) {
      const [a, b] = [...touchPoints.current.values()];
      pinch.current = {
        distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
        width: viewportRef.current.width, height: viewportRef.current.height,
        anchor: screenToViewportPoint({clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2}, event.currentTarget),
      };
      pinching.current = true;
      event.preventDefault(); event.stopPropagation();
    } else if (tool === "pan") {
      event.preventDefault(); event.stopPropagation(); startCanvasPan(event.nativeEvent);
    }
  };
  const touchMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (!touchPoints.current.has(event.pointerId)) return;
    touchPoints.current.set(event.pointerId, {clientX: event.clientX, clientY: event.clientY});
    if (!pinching.current) return;
    event.preventDefault(); event.stopPropagation();
    if (touchPoints.current.size !== 2 || !pinch.current) return;
    const [a, b] = [...touchPoints.current.values()];
    const start = pinch.current;
    const distance = Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY));
    const width = Math.max(fitViewportRef.current.width / maxZoom, Math.min(fitViewportRef.current.width / minZoom, start.width * start.distance / distance));
    const height = start.height * width / start.width;
    const current = viewportRef.current;
    const center = screenToViewportPoint({clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2}, event.currentTarget);
    setViewport({x: start.anchor.x - (center.x - current.x) / current.width * width,
      y: start.anchor.y - (center.y - current.y) / current.height * height, width, height});
  };
  const touchEnd = (event: React.PointerEvent<SVGSVGElement>) => {
    touchPoints.current.delete(event.pointerId);
    if (!touchPoints.current.size) { pinch.current = null; pinching.current = false; }
  };

  const handleCanvasPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (event.button === 2 && event.target === event.currentTarget) {
      event.preventDefault();
      startCanvasPan(event.nativeEvent, true);
      return;
    }
    if (event.button !== 0 || event.target !== event.currentTarget) {
      return;
    }
    event.preventDefault();
    if (tool === "pan") {
      startCanvasPan(event.nativeEvent);
      return;
    }
    if (tool === "select" || tool === "arrow") {
      setSelectedEdgeId(null);
      setPendingFromId(null);
      if (tool === "select") {
        if (event.pointerType === "touch") {
          startCanvasPan(event.nativeEvent);
        } else {
          startSelectionBox(event.nativeEvent);
        }
      } else {
        setSelectedIds([]);
      }
      return;
    }

    const point = screenToDiagramPoint(event, event.currentTarget, diagramRef.current);
    const node = createDiagramNode(tool, point, color);
    if (diagramIconForKind(tool)) {
      node.w = 76;
      node.h = 101;
    }
    patchDiagram((current) => ({ ...current, nodes: [...current.nodes, node] }));
    setSelectedIds([node.id]);
    setSelectedEdgeId(null);
    setTool("select");
    setElementMenuOpen(false);
  };

  const handleNodePointerDown = (event: React.PointerEvent<SVGGElement>, nodeId: string, forceIds?: string[]) => {
    event.preventDefault();
    event.stopPropagation();

    if (editingId) {
      return;
    }

    if (tool === "pan") {
      startCanvasPan(event.nativeEvent);
      return;
    }

    if (tool === "arrow") {
      if (!pendingFromId) {
        setPendingFromId(nodeId);
        setSelectedIds([nodeId]);
        setSelectedEdgeId(null);
        return;
      }
      if (pendingFromId !== nodeId) {
        patchDiagram((current) => ({ ...current, edges: [...current.edges, { ...createDiagramEdge(pendingFromId, nodeId, color), route: "straight" }] }));
      }
      setPendingFromId(null);
      setTool("select");
      return;
    }

    const multi = event.shiftKey || event.metaKey || event.ctrlKey;
    if (multi) {
      setSelectedEdgeId(null);
      setSelectedIds((current) => current.includes(nodeId) ? current.filter((id) => id !== nodeId) : [...current, nodeId]);
      return;
    }

    const beginDrag = (startEvent: { clientX: number; clientY: number }, trackMove: boolean) => {
      const clickedIds = forceIds ?? [nodeId];
      const currentlyWholeGroup = diagramRef.current.groups?.some(
        (group) => group.members.length === selectedIds.length && group.members.every((id) => selectedIds.includes(id)),
      );
      const movingIds =
        !currentlyWholeGroup && clickedIds.every((id) => selectedIds.includes(id)) ? selectedIds : clickedIds;
      setSelectedIds(movingIds);
      setSelectedEdgeId(null);
      if (!trackMove) {
        return;
      }
      const svg = svgRef.current;
      const movingNodes = diagramRef.current.nodes.filter((item) => movingIds.includes(item.id));
      if (!svg || !movingNodes.length) {
        return;
      }

      const start = screenToDiagramPoint(startEvent, svg, diagramRef.current);
      const startPositions = new Map(movingNodes.map((node) => [node.id, { x: node.x, y: node.y }]));
      // Boxes are taken from the layout, so snapping happens in the space that is drawn:
      // in isometric mode that is the projected shape, which is what the user is aiming at.
      const startLayout = layoutDiagram(diagramRef.current);
      const toBox = (node: { id: string; hx: number; hy: number; hw: number; hh: number }): GuideBox => ({
        id: node.id,
        x: node.hx,
        y: node.hy,
        w: node.hw,
        h: node.hh,
      });
      const movingBoxes = startLayout.nodes.filter((node) => startPositions.has(node.id)).map(toBox);
      const staticBoxes = startLayout.nodes.filter((node) => !startPositions.has(node.id)).map(toBox);

      const move = (moveEvent: PointerEvent) => {
        const currentSvg = svgRef.current;
        if (!currentSvg) {
          return;
        }
        const point = screenToDiagramPoint(moveEvent, currentSvg, diagramRef.current);
        const raw = diagramToLayoutPoint(diagramRef.current.mode, point.x - start.x, point.y - start.y);
        // Alt drags freely, so alignment stays an aid rather than a constraint.
        const snapped = moveEvent.altKey
          ? { dx: raw.x, dy: raw.y, guides: [], spacing: [] }
          : snapToGuides(movingBoxes, staticBoxes, raw.x, raw.y, snapThreshold(currentSvg));
        const model = layoutToDiagramPoint(diagramRef.current.mode, snapped.dx, snapped.dy);
        const dx = Math.round(model.x);
        const dy = Math.round(model.y);
        setGuides(snapped.guides);
        setSpacing(snapped.spacing);
        patchDiagram(
          (current) => ({
            ...current,
            nodes: current.nodes.map((item) =>
              startPositions.has(item.id) ? { ...item, x: (startPositions.get(item.id)?.x ?? item.x) + dx, y: (startPositions.get(item.id)?.y ?? item.y) + dy } : item,
            ),
          }),
          { commit: false },
        );
      };

      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        setGuides([]);
        setSpacing([]);
        resolveGroupMembershipAfterDrag(movingIds);
        commitDiagram();
      };

      window.addEventListener("pointermove", move, { signal: pointerAbortRef.current.signal });
      window.addEventListener("pointerup", up, { signal: pointerAbortRef.current.signal });
      window.addEventListener("pointercancel", up, { signal: pointerAbortRef.current.signal });
    };

    if (event.pointerType === "touch") {
      const pointerId = event.pointerId;
      const startClient = { clientX: event.clientX, clientY: event.clientY };
      const moveThreshold = 10;
      let settled = false;
      let longPressTimer: number;

      const cleanup = () => {
        window.clearTimeout(longPressTimer);
        window.removeEventListener("pointermove", watchMove);
        window.removeEventListener("pointerup", watchUp);
        window.removeEventListener("pointercancel", watchCancel);
      };

      const watchMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId || settled) {
          return;
        }
        if (Math.hypot(moveEvent.clientX - startClient.clientX, moveEvent.clientY - startClient.clientY) > moveThreshold) {
          settled = true;
          cleanup();
          beginDrag(startClient, true);
        }
      };

      const watchUp = (upEvent: PointerEvent) => {
        if (upEvent.pointerId !== pointerId || settled) {
          return;
        }
        settled = true;
        cleanup();
        beginDrag(upEvent, false);
      };

      const watchCancel = (cancelEvent: PointerEvent) => {
        if (cancelEvent.pointerId !== pointerId) {
          return;
        }
        settled = true;
        cleanup();
      };

      longPressTimer = window.setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        setSelectedEdgeId(null);
        setSelectedIds((current) => (current.includes(nodeId) ? current.filter((id) => id !== nodeId) : [...current, nodeId]));
      }, 450);

      window.addEventListener("pointermove", watchMove, { signal: pointerAbortRef.current.signal });
      window.addEventListener("pointerup", watchUp, { signal: pointerAbortRef.current.signal });
      window.addEventListener("pointercancel", watchCancel, { signal: pointerAbortRef.current.signal });
      return;
    }

    beginDrag(event, true);
  };

  const handleResizePointerDown = (event: React.PointerEvent<SVGRectElement>, nodeId: string) => {
    event.preventDefault();
    event.stopPropagation();

    const svg = svgRef.current;
    const node = diagramRef.current.nodes.find((item) => item.id === nodeId);
    if (!svg || !node) {
      return;
    }

    setSelectedIds([nodeId]);
    setSelectedEdgeId(null);
    const start = screenToDiagramPoint(event, svg, diagramRef.current);
    const size = sizeForNode(node);
    const base = { w: size.w, h: size.h };

    const move = (moveEvent: PointerEvent) => {
      const currentSvg = svgRef.current;
      if (!currentSvg) {
        return;
      }
      const point = screenToDiagramPoint(moveEvent, currentSvg, diagramRef.current);
      const width = Math.max(44, Math.round(base.w + point.x - start.x));
      const height = Math.max(28, Math.round(base.h + point.y - start.y));
      patchDiagram(
        (current) => ({
          ...current,
          nodes: current.nodes.map((item) => (item.id === nodeId ? { ...item, w: width, h: height } : item)),
        }),
        { commit: false },
      );
    };

    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      commitDiagram();
    };

    window.addEventListener("pointermove", move, { signal: pointerAbortRef.current.signal });
    window.addEventListener("pointerup", up, { signal: pointerAbortRef.current.signal });
    window.addEventListener("pointercancel", up, { signal: pointerAbortRef.current.signal });
  };

  const handleGroupResizePointerDown = (
    event: React.PointerEvent<SVGRectElement>,
    groupId: string,
    signX: 1 | -1,
    signY: 1 | -1,
  ) => {
    event.preventDefault();
    event.stopPropagation();

    const svg = svgRef.current;
    const group = diagramRef.current.groups?.find((item) => item.id === groupId);
    if (!svg || !group) {
      return;
    }

    const start = screenToDiagramPoint(event, svg, diagramRef.current);
    const basePadding = Math.max(minGroupPadding, group.padding ?? defaultGroupPadding);

    const move = (moveEvent: PointerEvent) => {
      const currentSvg = svgRef.current;
      if (!currentSvg) {
        return;
      }
      const point = screenToDiagramPoint(moveEvent, currentSvg, diagramRef.current);
      const delta = ((point.x - start.x) * signX + (point.y - start.y) * signY) / 2;
      const padding = Math.max(minGroupPadding, Math.round(basePadding + delta));
      patchDiagram(
        (current) => ({
          ...current,
          groups: current.groups?.map((item) => (item.id === groupId ? { ...item, padding } : item)),
        }),
        { commit: false },
      );
    };

    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      commitDiagram();
    };

    window.addEventListener("pointermove", move, { signal: pointerAbortRef.current.signal });
    window.addEventListener("pointerup", up, { signal: pointerAbortRef.current.signal });
    window.addEventListener("pointercancel", up, { signal: pointerAbortRef.current.signal });
  };

  const handleEdgePointerDown = (event: React.PointerEvent<SVGGElement>, edgeId: string) => {
    if (tool !== "select") {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setSelectedEdgeId(edgeId);
    setSelectedIds([]);
    setPendingFromId(null);
  };

  const handleWaypointPointerDown = (event: React.PointerEvent<SVGElement>, index: number) => {
    if (event.button !== 0 || tool !== "select" || !selectedEdge || !svgRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    waypointDragCleanupRef.current?.();
    const edgeId = selectedEdge.id;
    const original = selectedEdge.waypoints;
    const points = edgeWaypoints.map((point) => ({ ...point }));
    const start = screenToDiagramPoint(event.nativeEvent, svgRef.current, diagramRef.current);
    const pointerId = event.pointerId;
    let moved = false;
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId || !svgRef.current) return;
      const point = screenToDiagramPoint(next, svgRef.current, diagramRef.current);
      const dx = point.x - start.x, dy = point.y - start.y;
      if (!moved && Math.hypot(next.clientX - event.clientX, next.clientY - event.clientY) < 3) return;
      moved = true;
      patchDiagram((current) => ({ ...current, edges: current.edges.map((edge) => edge.id === edgeId
        ? { ...edge, waypoints: points.map((p, i) => i === index ? { x: p.x + dx, y: p.y + dy } : p) } : edge) }), { commit: false });
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      waypointDragCleanupRef.current = null;
    };
    const up = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      cleanup();
      if (moved) commitDiagram();
    };
    const cancel = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      cleanup();
      if (moved) patchDiagram((current) => ({ ...current, edges: current.edges.map((edge) => edge.id === edgeId ? { ...edge, waypoints: original } : edge) }), { commit: false });
    };
    waypointDragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", move, { signal: pointerAbortRef.current.signal });
    window.addEventListener("pointerup", up, { signal: pointerAbortRef.current.signal });
    window.addEventListener("pointercancel", cancel, { signal: pointerAbortRef.current.signal });
  };

  const handleEdgeLabelPointerDown = (event: React.PointerEvent<SVGElement>, edgeId: string) => {
    event.preventDefault();
    event.stopPropagation();

    if (editingId) return;
    if (tool === "pan") {
      startCanvasPan(event.nativeEvent);
      return;
    }

    setSelectedEdgeId(edgeId);
    setSelectedIds([]);

    const svg = svgRef.current;
    const edge = diagramRef.current.edges.find((e) => e.id === edgeId);
    if (!svg || !edge) return;

    const currentLayout = layoutDiagram(diagramRef.current);
    const fromNode = currentLayout.nodes.find(n => n.id === edge.from);
    const toNode = currentLayout.nodes.find(n => n.id === edge.to);
    if (!fromNode || !toNode) return;

    const move = (moveEvent: PointerEvent) => {
      const currentSvg = svgRef.current;
      if (!currentSvg) return;

      const point = screenToDiagramPoint(moveEvent, currentSvg, diagramRef.current);
      const raw = diagramToLayoutPoint(diagramRef.current.mode, point.x, point.y);

      let t = 0.5;
      const pathEl = currentSvg.querySelector(`path[data-edge-id="${edge.id}"]`) as SVGPathElement | null;
      if (pathEl) {
        const trackLength = pathEl.getTotalLength();
        let bestT = 0.5;
        let minDist = Infinity;
        const samples = 40;
        for (let i = 0; i <= samples; i++) {
          const sampleT = i / samples;
          const p = pathEl.getPointAtLength(sampleT * trackLength);
          const distSq = (p.x - raw.x) ** 2 + (p.y - raw.y) ** 2;
          if (distSq < minDist) {
            minDist = distSq;
            bestT = sampleT;
          }
        }
        t = bestT;
      } else {
        const A = { x: fromNode.cx, y: fromNode.cy };
        const B = { x: toNode.cx, y: toNode.cy };
        const dx = B.x - A.x;
        const dy = B.y - A.y;
        const lenSq = dx * dx + dy * dy;
        if (lenSq > 0) {
          const dot = (raw.x - A.x) * dx + (raw.y - A.y) * dy;
          t = Math.max(0, Math.min(1, dot / lenSq));
        }
      }

      patchDiagram(
        (current) => ({
          ...current,
          edges: current.edges.map((e) =>
            e.id === edgeId ? { ...e, labelPosition: t } : e
          ),
        }),
        { commit: false }
      );
    };

    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      commitDiagram();
    };

    window.addEventListener("pointermove", move, { signal: pointerAbortRef.current.signal });
    window.addEventListener("pointerup", up, { signal: pointerAbortRef.current.signal });
    window.addEventListener("pointercancel", up, { signal: pointerAbortRef.current.signal });
  };

  const startSelectionBox = (event: PointerEvent) => {
    const svg = svgRef.current;
    if (!svg) {
      return;
    }

    svg.setPointerCapture(event.pointerId);
    const start = screenToViewportPoint(event, svg);
    const startClient = { x: event.clientX, y: event.clientY };
    let moved = false;

    const move = (moveEvent: PointerEvent) => {
      moveEvent.preventDefault();
      const point = screenToViewportPoint(moveEvent, svg);
      if (Math.abs(moveEvent.clientX - startClient.x) + Math.abs(moveEvent.clientY - startClient.y) > 4) {
        moved = true;
      }
      if (!moved) {
        return;
      }
      setSelectionBox(normalizedBox(start, point));
    };

    const up = (upEvent: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (svg.hasPointerCapture(event.pointerId)) {
        svg.releasePointerCapture(event.pointerId);
      }
      if (pinching.current || upEvent.type === "pointercancel") {
        setSelectionBox(null);
        return;
      }
      if (!moved) {
        setSelectedIds([]);
        setSelectionBox(null);
        return;
      }

      const box = normalizedBox(start, screenToViewportPoint(upEvent, svg));
      const nextIds = layoutRef.current.nodes.filter((node) => boxIntersectsNode(box, node)).map((node) => node.id);
      setSelectedIds(nextIds);
      setSelectionBox(null);
    };

    window.addEventListener("pointermove", move, { signal: pointerAbortRef.current.signal });
    window.addEventListener("pointerup", up, { signal: pointerAbortRef.current.signal });
    window.addEventListener("pointercancel", up, { signal: pointerAbortRef.current.signal });
  };

  const deleteSelected = () => {
    if (selectedEdgeId) {
      const edgeId = selectedEdgeId;
      patchDiagram((current) => ({
        ...current,
        edges: current.edges.filter((edge) => edge.id !== edgeId),
      }));
      setSelectedEdgeId(null);
      return;
    }
    if (!selectedIds.length) {
      return;
    }
    const selected = new Set(selectedIds);
    patchDiagram((current) => ({
      ...current,
      nodes: current.nodes.filter((node) => !selected.has(node.id)),
      edges: current.edges.filter((edge) => !selected.has(edge.from) && !selected.has(edge.to)),
      groups: current.groups
        ?.map((group) => ({ ...group, members: group.members.filter((id) => !selected.has(id)) }))
        .filter((group) => group.members.length >= 2),
    }));
    setSelectedIds([]);
    setPendingFromId(null);
  };

  const groupSelected = () => {
    if (liveDiagram.mode !== "iso" || selectedIds.length < 2) {
      return;
    }
    const members = [...selectedIds];
    const nextColor = colors[(diagramRef.current.groups?.length ?? 0) % colors.length];
    patchDiagram((current) => {
      const groups = (current.groups ?? [])
        .map((group) => ({ ...group, members: group.members.filter((id) => !members.includes(id)) }))
        .filter((group) => group.members.length >= 2);
      return { ...current, groups: [...groups, createDiagramGroup(members, nextColor)] };
    });
    setSelectedIds(members);
  };

  const ungroupSelected = () => {
    if (!selectedGroup) {
      return;
    }
    const groupId = selectedGroup.id;
    patchDiagram((current) => ({ ...current, groups: current.groups?.filter((group) => group.id !== groupId) }));
  };

  const renameGroup = (name: string) => {
    if (!selectedGroup) {
      return;
    }
    const groupId = selectedGroup.id;
    patchDiagram((current) => ({
      ...current,
      groups: current.groups?.map((group) => (group.id === groupId ? { ...group, name: name || undefined } : group)),
    }));
  };

  const positionGroupLabel = (position: Pick<DiagramGroup, "labelEdge" | "labelAlign">) => {
    if (!selectedGroup) return;
    const groupId = selectedGroup.id;
    patchDiagram((current) => ({
      ...current,
      groups: current.groups?.map((group) => group.id === groupId ? { ...group, ...position } : group),
    }));
  };

  const applyGroupColor = (nextColor: DiagramColor) => {
    if (!selectedGroup) {
      return;
    }
    const groupId = selectedGroup.id;
    patchDiagram((current) => ({
      ...current,
      groups: current.groups?.map((group) => (group.id === groupId ? { ...group, color: nextColor } : group)),
    }));
  };

  const resolveGroupMembershipAfterDrag = (movedIds: string[]) => {
    const diagram = diagramRef.current;
    const groups = diagram.groups ?? [];
    if (diagram.mode !== "iso" || !movedIds.length || !groups.length) {
      return;
    }
    const wholeGroupDrag = groups.some(
      (group) => group.members.length === movedIds.length && group.members.every((id) => movedIds.includes(id)),
    );
    if (wholeGroupDrag) {
      return;
    }
    const layout = layoutDiagram(diagram);
    const layoutById = new Map(layout.nodes.map((node) => [node.id, node]));
    let nextGroups = groups;
    let changed = false;
    for (const nodeId of movedIds) {
      const laidOut = layoutById.get(nodeId);
      if (!laidOut) {
        continue;
      }
      const currentGroupId = nextGroups.find((group) => group.members.includes(nodeId))?.id;
      const target = layout.groups.find(
        (group) => group.id !== currentGroupId && pointInPolygon(laidOut.cx, laidOut.cy, group.points),
      );
      if (!target) {
        continue;
      }
      changed = true;
      nextGroups = nextGroups
        .map((group) =>
          group.id === currentGroupId
            ? { ...group, members: group.members.filter((id) => id !== nodeId) }
            : group.id === target.id
            ? { ...group, members: [...group.members, nodeId] }
            : group,
        )
        .filter((group) => group.members.length >= 2);
    }
    if (changed) {
      patchDiagram((current) => ({ ...current, groups: nextGroups }));
    }
  };

  const duplicateSelected = () => {
    if (!selectedIds.length) {
      return;
    }
    const selected = new Set(selectedIds);
    const sources = diagramRef.current.nodes.filter((node) => selected.has(node.id));
    if (!sources.length) {
      return;
    }
    const clones = sources.map((node) => duplicateDiagramNode(node));
    const idMap = new Map(sources.map((node, index) => [node.id, clones[index].id]));
    const edges = diagramRef.current.edges
      .filter((edge) => selected.has(edge.from) && selected.has(edge.to))
      .map((edge) => {
        const clone = createDiagramEdge(idMap.get(edge.from) ?? edge.from, idMap.get(edge.to) ?? edge.to, edge.color);
        return { ...edge, id: clone.id, from: clone.from, to: clone.to, waypoints: edge.waypoints?.map((point) => ({ x: point.x + clones[0].x - sources[0].x, y: point.y + clones[0].y - sources[0].y })) };
      });
    patchDiagram((current) => ({ ...current, nodes: [...current.nodes, ...clones], edges: [...current.edges, ...edges] }));
    setSelectedIds(clones.map((node) => node.id));
    setSelectedEdgeId(null);
  };

  const copySelected = () => {
    if (!selectedIds.length) {
      return;
    }
    const selected = new Set(selectedIds);
    const nodes = diagramRef.current.nodes.filter((node) => selected.has(node.id));
    if (!nodes.length) {
      return;
    }
    clipboardRef.current = {
      nodes,
      edges: diagramRef.current.edges.filter((edge) => selected.has(edge.from) && selected.has(edge.to)),
    };
  };

  const pasteClipboard = () => {
    const clipboard = clipboardRef.current;
    if (!clipboard || !clipboard.nodes.length) {
      return;
    }
    const clones = clipboard.nodes.map((node) => duplicateDiagramNode(node));
    const idMap = new Map(clipboard.nodes.map((node, index) => [node.id, clones[index].id]));
    const edges = clipboard.edges.map((edge) => {
      const clone = createDiagramEdge(idMap.get(edge.from) ?? edge.from, idMap.get(edge.to) ?? edge.to, edge.color);
      return { ...edge, id: clone.id, from: clone.from, to: clone.to, waypoints: edge.waypoints?.map((point) => ({ x: point.x + clones[0].x - clipboard.nodes[0].x, y: point.y + clones[0].y - clipboard.nodes[0].y })) };
    });
    patchDiagram((current) => ({ ...current, nodes: [...current.nodes, ...clones], edges: [...current.edges, ...edges] }));
    clipboardRef.current = { nodes: clones, edges };
    setSelectedIds(clones.map((node) => node.id));
    setSelectedEdgeId(null);
  };

  const setNodeLabel = (nodeId: string, label: string) => {
    patchDiagram(
      (current) => ({
        ...current,
        nodes: current.nodes.map((node) => (node.id === nodeId ? { ...node, label } : node)),
      }),
      { commit: false },
    );
  };

  // The laid-out label is trimmed for rendering; the input must show the raw value or a
  // space typed between two words would be swallowed as it is entered.
  const edgeLabelSource = (edgeId: string) => liveDiagram.edges.find((edge) => edge.id === edgeId)?.label ?? "";

  /** Same contract in the inspector, where blur is what usually commits. */
  const commitOnPlainEnter = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      event.currentTarget.blur();
    }
  };

  /** Enter commits, Shift+Enter breaks the line — the textarea inserts it itself. */
  const handleLabelKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape" || (event.key === "Enter" && !event.shiftKey)) {
      event.preventDefault();
      stopInlineLabelEdit();
    }
  };

  const setEdgeLabel = (edgeId: string, label: string) => {
    patchDiagram(
      (current) => ({
        ...current,
        edges: current.edges.map((edge) => (edge.id === edgeId ? { ...edge, label } : edge)),
      }),
      { commit: false },
    );
  };

  // Shares editingId with node renaming: only one thing is ever renamed inline, so the
  // focus effect, the outside-click dismissal and Escape all keep working unchanged.
  const startInlineEdgeLabelEdit = (event: React.MouseEvent<SVGGElement>, edgeId: string) => {
    event.preventDefault();
    event.stopPropagation();
    setSelectedIds([]);
    setSelectedEdgeId(edgeId);
    setEditingId(edgeId);
    setTool("select");
  };

  const startInlineLabelEdit = (event: React.MouseEvent<SVGGElement>, nodeId: string) => {
    event.preventDefault();
    event.stopPropagation();
    setSelectedIds([nodeId]);
    setSelectedEdgeId(null);
    setEditingId(nodeId);
    setTool("select");
  };

  const stopInlineLabelEdit = () => {
    setEditingId(null);
    commitDiagram();
  };

  const handleEditorPointerDownCapture = (event: React.PointerEvent<HTMLDivElement>) => {
    if (editingId && event.target !== labelInputRef.current && !labelInputRef.current?.contains(event.target as Node)) {
      stopInlineLabelEdit();
    }
    if (exportOpen && event.target instanceof Node && !(event.target as Element).closest?.(".diagram-export")) {
      setExportOpen(false);
    }
  };

  const applyColor = (nextColor: DiagramColor) => {
    setColor(nextColor);
    if (selectedEdgeId) {
      patchDiagram((current) => ({
        ...current,
        edges: current.edges.map((edge) => (edge.id === selectedEdgeId ? { ...edge, color: nextColor } : edge)),
      }));
      return;
    }
    if (!selectedIds.length) {
      return;
    }
    const selected = new Set(selectedIds);
    patchDiagram((current) => ({
      ...current,
      nodes: current.nodes.map((node) => (selected.has(node.id) ? { ...node, color: nextColor } : node)),
    }));
  };

  const setDefaultColor = (nextColor: DiagramColor) => {
    setColor(nextColor);
  };

  const applyTone = (tone: DiagramIconTone) => {
    if (!selectedIds.length) {
      return;
    }
    const selected = new Set(selectedIds);
    patchDiagram((current) => ({
      ...current,
      nodes: current.nodes.map((node) => (selected.has(node.id) ? { ...node, tone } : node)),
    }));
  };

  const setSelectedIconSize = (size: number) => {
    const selectedId = selectedNode?.id;
    if (!selectedId) {
      return;
    }
    const nextSize = { w: size, h: size + 25 };
    patchDiagram((current) => ({
      ...current,
      nodes: current.nodes.map((node) =>
        node.id === selectedId ? withCenteredNodeSize(node, nextSize, { boxed: undefined }) : node,
      ),
    }));
  };

  const patchSelectedEdge = (patch: Partial<DiagramEdge>) => {
    if (!selectedEdgeId) {
      return;
    }
    patchDiagram((current) => ({
      ...current,
      edges: current.edges.map((edge) => (edge.id === selectedEdgeId ? { ...edge, ...patch } : edge)),
    }));
  };

  const setSelectedIconBoxed = (boxed: boolean) => {
    const selectedId = selectedNode?.id;
    if (!selectedId) {
      return;
    }
    const fallback = diagramKinds[selectedNode.kind] ?? diagramKinds.box;
    const nextSize = boxed ? boxedIconSize : { w: fallback.w, h: fallback.h };
    patchDiagram((current) => ({
      ...current,
      nodes: current.nodes.map((node) =>
        node.id === selectedId ? withCenteredNodeSize(node, nextSize, { boxed: boxed ? true : undefined }) : node,
      ),
    }));
  };

  const setSelectedNodeLabelBoxed = (labelBoxed?: boolean) => {
    if (!selectedIds.length) {
      return;
    }
    const selected = new Set(selectedIds);
    patchDiagram((current) => ({
      ...current,
      nodes: current.nodes.map((node) =>
        selected.has(node.id) ? { ...node, labelBoxed } : node,
      ),
    }));
  };

  const startCanvasPan = (event: PointerEvent, temporary = false) => {
    const svg = svgRef.current;
    if (!svg) {
      return;
    }

    if (temporary) {
      setContextPanning(true);
    }

    const start = { x: event.clientX, y: event.clientY, viewport: viewportRef.current };

    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== event.pointerId || pinching.current) return;
      const rect = svg.getBoundingClientRect();
      const scaleX = start.viewport.width / Math.max(1, rect.width);
      const scaleY = start.viewport.height / Math.max(1, rect.height);
      setViewport({
        ...start.viewport,
        x: start.viewport.x - (moveEvent.clientX - start.x) * scaleX,
        y: start.viewport.y - (moveEvent.clientY - start.y) * scaleY,
      });
    };

    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (temporary) {
        setContextPanning(false);
      }
    };

    window.addEventListener("pointermove", move, { signal: pointerAbortRef.current.signal });
    window.addEventListener("pointerup", up, { signal: pointerAbortRef.current.signal });
    window.addEventListener("pointercancel", up, { signal: pointerAbortRef.current.signal });
  };

  const zoomTo = (nextZoom: number) => {
    const clamped = Math.max(minZoom, Math.min(maxZoom, nextZoom));
    const fit = fitViewportRef.current;
    const current = viewportRef.current;
    const nextWidth = fit.width / clamped;
    const nextHeight = fit.height / clamped;
    setViewport({
      x: current.x + (current.width - nextWidth) / 2,
      y: current.y + (current.height - nextHeight) / 2,
      width: nextWidth,
      height: nextHeight,
    });
  };

  const fitCanvas = () => {
    const next = viewportFromViewBox(layoutRef.current.viewBox);
    fitViewportRef.current = next;
    setViewport(next);
  };

  const handleCanvasWheel = (event: WheelEvent) => {
    event.preventDefault();
    const svg = svgRef.current;
    if (!svg) {
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      const currentZoom = fitViewportRef.current.width / viewportRef.current.width;
      zoomAt(currentZoom * Math.exp(-event.deltaY * 0.002), screenToViewportPoint(event, svg));
      return;
    }
    const rect = svg.getBoundingClientRect();
    const current = viewportRef.current;
    const scaleX = current.width / Math.max(1, rect.width);
    const scaleY = current.height / Math.max(1, rect.height);
    setViewport({
      ...current,
      x: current.x + event.deltaX * scaleX,
      y: current.y + event.deltaY * scaleY,
    });
  };

  const zoomAt = (nextZoom: number, center: { x: number; y: number }) => {
    const clamped = Math.max(minZoom, Math.min(maxZoom, nextZoom));
    const fit = fitViewportRef.current;
    const current = viewportRef.current;
    const nextWidth = fit.width / clamped;
    const nextHeight = fit.height / clamped;
    const ratioX = (center.x - current.x) / current.width;
    const ratioY = (center.y - current.y) / current.height;
    setViewport({
      x: center.x - nextWidth * ratioX,
      y: center.y - nextHeight * ratioY,
      width: nextWidth,
      height: nextHeight,
    });
  };

  const openAiDialog = () => {
    setAiError(null);
    setAiDialogOpen(true);
  };

  const closeAiDialog = () => {
    if (aiLoading) {
      return;
    }
    setAiDialogOpen(false);
    setAiError(null);
  };

  const generateDiagramFromPrompt = async () => {
    const prompt = aiPrompt.trim();
    if (!prompt || aiLoading) {
      return;
    }

    setAiLoading(true);
    setAiError(null);
    try {
      const currentDiagram = diagramRef.current;
      const response = await generateAI(buildDiagramAdditionPrompt(prompt, currentDiagram));
      const generated = addGeneratedDiagram(response.text, currentDiagram);
      patchDiagram(() => generated.diagram);
      setSelectedIds(generated.addedNodeIds);
      setSelectedEdgeId(generated.addedNodeIds.length ? null : generated.addedEdgeIds[0] ?? null);
      setPendingFromId(null);
      setTool("select");
      setAiDialogOpen(false);
      setAiPrompt("");
    } catch (error) {
      setAiError(error instanceof Error ? error.message : "Unable to generate diagram.");
    } finally {
      setAiLoading(false);
    }
  };

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) {
      return;
    }
    svg.addEventListener("wheel", handleCanvasWheel, { passive: false, capture: true });
    return () => svg.removeEventListener("wheel", handleCanvasWheel, { capture: true });
  });

  return (
    <div className={`diagram-editor${propertiesOpen ? " properties-open" : ""}`} role="dialog" aria-modal="true" aria-label="Diagram editor" onPointerDownCapture={handleEditorPointerDownCapture}>
      <header className="diagram-editor-topbar">
        <div className="diagram-editor-crumb">
          <div className="diagram-editor-identity">
            {title ? <span className="diagram-editor-note" title={title}>{title}</span> : null}
            <input
              ref={titleInputRef}
              className="diagram-editor-title"
              aria-label="Diagram title"
              placeholder="Add a title…"
              maxLength={160}
              value={titleDraft ?? liveDiagram.title ?? ""}
              onFocus={() => { cancelTitleEditRef.current = false; setTitleDraft(diagramRef.current.title ?? ""); }}
              onChange={(event) => { titleDraftRef.current = event.target.value; dirtyRef.current = true; setTitleDraft(event.target.value); }}
              onBlur={(event) => {
                const nextTitle = event.target.value.replace(/\s+/g, " ").trim() || undefined;
                if (!cancelTitleEditRef.current && nextTitle !== diagramRef.current.title) {
                  patchDiagram((current) => ({ ...current, title: nextTitle }));
                }
                cancelTitleEditRef.current = false;
                titleDraftRef.current = null;
                setTitleDraft(null);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === "Enter" || event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  cancelTitleEditRef.current = event.key === "Escape";
                  event.currentTarget.blur();
                }
              }}
            />
          </div>
        </div>
        {peers.length ? (
          <div className="live-peers" aria-label={`Also here: ${peers.map((peer) => peer.name).join(", ")}`}>
            {peers.map((peer) => (
              <span key={peer.id} className="live-peer" style={{ background: peer.color }} tabIndex={0} role="img" aria-label={peer.name}>
                {peer.name.slice(0, 1).toUpperCase()}
                <span className="live-peer-label" aria-hidden="true">{peer.name}</span>
              </span>
            ))}
          </div>
        ) : null}
        {saving ? <span role="status">Saving…</span> : null}
        {saveError ? <span role="alert">{saveError} <button type="button" onClick={() => void handleClose()}>Retry save</button></span> : null}
        <div className="diagram-editor-actions">
          {aiEnabled ? (
            <button className="topbar-button" onClick={openAiDialog}>
              <Sparkles size={14} strokeWidth={1.9} />
              <span>Describe</span>
            </button>
          ) : null}
          <div className="diagram-export">
            <button className="topbar-button" onClick={() => setExportOpen((open) => !open)} aria-haspopup="menu" aria-expanded={exportOpen} style={{ marginLeft: "4px" }}>
              <Download size={14} strokeWidth={1.9} />
              <span>Export</span>
            </button>
            {exportOpen ? (
              <div className="diagram-export-menu" role="menu">
                <button role="menuitem" disabled={exportBusy} onClick={() => runExport("png")}>PNG</button>
                <button role="menuitem" disabled={exportBusy} onClick={() => runExport("svg")}>SVG</button>
                <label className="diagram-export-toggle">
                  <input
                    type="checkbox"
                    checked={exportBackground === "transparent"}
                    onChange={(event) => setExportBackground(event.target.checked ? "transparent" : "white")}
                  />
                  Transparent background
                </label>
              </div>
            ) : null}
          </div>
          <span className="diagram-editor-divider" aria-hidden="true"></span>
          <button className="topbar-icon-button" onClick={handleClose} aria-label="Close" title="Close">
            <X size={17} strokeWidth={2} />
          </button>
        </div>
      </header>

      <dialog
        ref={aiDialogRef}
        className="diagram-ai-dialog"
        aria-label="Add to diagram"
        onCancel={(event) => {
          if (aiLoading) {
            event.preventDefault();
            return;
          }
          setAiDialogOpen(false);
        }}
        onClose={() => {
          setAiDialogOpen(false);
        }}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void generateDiagramFromPrompt();
          }}
        >
          <header>
            <div>
              <strong>Add to diagram</strong>
              <span>{liveDiagram.mode === "iso" ? "Isometric" : "Flat"}</span>
            </div>
            <button type="button" className="topbar-icon-button" onClick={closeAiDialog} aria-label="Close" title="Close" disabled={aiLoading}>
              <X size={17} strokeWidth={2} />
            </button>
          </header>
          <textarea
            value={aiPrompt}
            onChange={(event) => setAiPrompt(event.target.value)}
            placeholder="PostgreSQL connecté au cluster Kubernetes avec une flèche"
            autoFocus
          />
          {aiError ? <p className="diagram-ai-dialog-error">{aiError}</p> : null}
          <footer>
            <button type="button" onClick={closeAiDialog} disabled={aiLoading}>
              Cancel
            </button>
            <button type="submit" className="strong" disabled={aiLoading || !aiPrompt.trim()}>
              <Wand2 size={14} strokeWidth={1.9} />
              {aiLoading ? "Adding" : "Add"}
            </button>
          </footer>
        </form>
      </dialog>

      <div className="diagram-editor-body">
        <svg
          ref={svgRef}
          className={["diagram-canvas", liveDiagram.mode === "iso" ? "is-iso" : "", tool === "pan" || contextPanning ? "is-panning" : ""].filter(Boolean).join(" ")}
          viewBox={`${viewport.x} ${viewport.y} ${viewport.width} ${viewport.height}`}
          onPointerDownCapture={touchStart}
          onPointerMoveCapture={touchMove}
          onPointerUpCapture={touchEnd}
          onPointerCancelCapture={touchEnd}
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={onPointer && ((event) => onPointer(screenToViewportPoint(event, event.currentTarget)))}
          onPointerLeave={onPointer && (() => onPointer(null))}
          onContextMenu={(event) => {
            if (event.target === event.currentTarget) {
              event.preventDefault();
            }
          }}
        >
          <defs>
            {colors.map((name) => (
              <marker
                key={name}
                id={`diagram-editor-arrow-${name}`}
                viewBox="0 0 10 10"
                refX="0"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M0 1L9 5L0 9z" fill={diagramPalette[name].stroke} />
              </marker>
            ))}
          </defs>

          {gridLines.length ? (
            <g className="diagram-grid" aria-hidden="true">
              {gridLines.map((line, index) => (
                <line key={index} x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} />
              ))}
            </g>
          ) : null}

          {layout.groups.map((group) => {
            const palette = diagramPalette[group.color] ?? diagramPalette.slate;
            const active = selectedGroup?.id === group.id;
            return (
              <polygon
                key={group.id}
                className="diagram-group-region"
                points={group.points}
                fill={palette.fill}
                stroke={palette.stroke}
                strokeWidth={active ? 2.2 : 1.4}
                strokeDasharray={active ? undefined : "6 5"}
                onPointerDown={(event) => handleNodePointerDown(event, group.source.members[0], group.source.members)}
              />
            );
          })}

          {layout.edges.map((edge) => (
            <g
              key={edge.id}
              className={tool === "select" ? "diagram-edge-hit" : undefined}
              onPointerDown={(event) => handleEdgePointerDown(event, edge.id)}
              onDoubleClick={(event) => startInlineEdgeLabelEdit(event, edge.id)}
            >
              <path data-edge-id={edge.id} d={edge.d} fill="none" stroke="transparent" strokeWidth="14" />
              <path
                data-edge-id={`visible-${edge.id}`}
                d={edge.d}
                fill="none"
                stroke={selectedEdgeId === edge.id ? "var(--accent)" : edge.color}
                strokeWidth={selectedEdgeId === edge.id ? edge.width + 0.8 : edge.width}
                strokeLinecap={edge.markerStart || edge.markerEnd || edge.arrowStart || edge.arrowEnd ? "butt" : "round"}
                strokeLinejoin="round"
                strokeDasharray={edge.dashed ? "7 6" : undefined}
                markerStart={edge.markerStart ? edge.markerStart.replace("#diagram-arrow-", "#diagram-editor-arrow-") : undefined}
                markerEnd={edge.markerEnd ? edge.markerEnd.replace("#diagram-arrow-", "#diagram-editor-arrow-") : undefined}
              />
              {[edge.arrowStart, edge.arrowEnd].map((d, index) => d ? (
                <path key={index} d={d} fill={selectedEdgeId === edge.id ? "var(--accent)" : edge.color} />
              ) : null)}
              {editingId === edge.id ? (
                <foreignObject
                  x={edge.labelX - inlineEdgeLabelWidth / 2}
                  y={edge.labelY - inlineLabelHeight(edgeLabelSource(edge.id)) / 2}
                  width={inlineEdgeLabelWidth}
                  height={inlineLabelHeight(edgeLabelSource(edge.id))}
                >
                  <textarea
                    ref={labelInputRef}
                    className="diagram-inline-label-input"
                    placeholder="Label"
                    rows={labelRowCount(edgeLabelSource(edge.id))}
                    value={edgeLabelSource(edge.id)}
                    onChange={(event) => setEdgeLabel(edge.id, event.target.value)}
                    onBlur={stopInlineLabelEdit}
                    onPointerDown={(event) => {
                      event.stopPropagation();
                    }}
                    onKeyDown={handleLabelKeyDown}
                  />
                </foreignObject>
              ) : edge.label ? (
                <g 
                  onPointerDown={(event) => handleEdgeLabelPointerDown(event, edge.id)}
                  style={{ cursor: "move" }}
                >
                  <EdgeLabelPlate label={edge.label} x={edge.labelX} y={edge.labelY} />
                  <text
                    className="diagram-edge-label"
                    textAnchor="middle"
                    dominantBaseline="central"
                    strokeWidth={edgeLabelHalo(edge.width)}
                  >
                    {labelLines(edge.label, edge.labelX, edge.labelY, 13, true).map((line, index) => (
                      <tspan key={index} x={line.x} y={line.y}>
                        {line.text}
                      </tspan>
                    ))}
                  </text>
                </g>
              ) : null}
            </g>
          ))}

          {selectionBox ? (
            <rect
              className="diagram-selection-box"
              x={selectionBox.x}
              y={selectionBox.y}
              width={selectionBox.width}
              height={selectionBox.height}
            />
          ) : null}

          {layout.nodes.map((node) => (
            <g
              key={node.id}
              className="diagram-node"
              onDoubleClick={(event) => startInlineLabelEdit(event, node.id)}
              onPointerDown={(event) => handleNodePointerDown(event, node.id)}
            >
              {node.faces.map((face, index) => (
                <path key={index} d={face.d} fill={face.fill} stroke={face.stroke} strokeWidth="1.4" />
              ))}
              {node.cap ? (
                <text x={node.cx} y={node.capY} textAnchor="middle" fontSize="8.5" letterSpacing="1" fontWeight="700" fill={node.color}>
                  {node.cap}
                </text>
              ) : null}
              {node.icon ? <DiagramNodeIcon node={node} mode={liveDiagram.mode} /> : null}
              <rect
                x={node.hx}
                y={node.hy}
                width={node.hw}
                height={node.hh}
                rx="7"
                fill="transparent"
                stroke={pendingFromId === node.id ? "var(--accent)" : node.color}
                strokeWidth="1.5"
                strokeDasharray="4 3"
                opacity={selectedIds.includes(node.id) || pendingFromId === node.id ? 1 : 0}
              />
              {selectedIds.length === 1 && selectedIds.includes(node.id) && tool !== "pan" ? (
                <>
                <rect
                  className="diagram-resize-handle"
                  x={node.hx + node.hw - 7}
                  y={node.hy + node.hh - 7}
                  width="14"
                  height="14"
                  rx="4"
                  onPointerDown={(event) => handleResizePointerDown(event, node.id)}
                />
                <rect
                  className="diagram-touch-handle"
                  x={node.hx + node.hw - 7}
                  y={node.hy + node.hh - 7}
                  width="14"
                  height="14"
                  rx="4"
                  onPointerDown={(event) => handleResizePointerDown(event, node.id)}
                />
                </>
              ) : null}
            </g>
          ))}

          {layout.nodes.map((node) =>
            editingId === node.id ? (
              <foreignObject
                key={node.id}
                x={node.cx - inlineLabelWidth(node.hw) / 2}
                y={node.labelY - 16}
                width={inlineLabelWidth(node.hw)}
                height={inlineLabelHeight(node.label)}
              >
                <textarea
                  ref={labelInputRef}
                  className="diagram-inline-label-input"
                  rows={labelRowCount(node.label)}
                  value={node.label}
                  onChange={(event) => setNodeLabel(node.id, event.target.value)}
                  onBlur={stopInlineLabelEdit}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                  }}
                  onKeyDown={handleLabelKeyDown}
                />
              </foreignObject>
            ) : (
              <foreignObject
                key={node.id}
                x={node.cx - 100}
                y={node.labelY - 18}
                width="200"
                height="28"
                style={{ overflow: "visible", pointerEvents: "none" }}
              >
                <div className={resolveLabelBoxed(node.source.labelBoxed, liveDiagram.mode) ? "diagram-node-label bare" : "diagram-node-label"}>
                  <span>{node.label}</span>
                </div>
              </foreignObject>
            ),
          )}

          {layout.groups.map((group) =>
            group.tab ? (
              <g key={group.id}>
                <polygon className="diagram-group-tab" points={group.tab.points} fill={diagramPalette[group.color]?.stroke ?? diagramPalette.slate.stroke} />
                <text
                  className="diagram-group-tab-label"
                  x={0}
                  y={0}
                  textAnchor="middle"
                  dominantBaseline="central"
                  transform={group.tab.transform}
                >
                  {group.name}
                </text>
              </g>
            ) : null,
          )}

          {selectedGroup && tool !== "pan"
            ? (() => {
                const activeGroup = layout.groups.find((group) => group.id === selectedGroup.id);
                if (!activeGroup) {
                  return null;
                }
                const corners: Array<{ x: number; y: number; signX: 1 | -1; signY: 1 | -1 }> = [
                  { x: activeGroup.hx, y: activeGroup.hy, signX: -1, signY: -1 },
                  { x: activeGroup.hx + activeGroup.hw, y: activeGroup.hy, signX: 1, signY: -1 },
                  { x: activeGroup.hx + activeGroup.hw, y: activeGroup.hy + activeGroup.hh, signX: 1, signY: 1 },
                  { x: activeGroup.hx, y: activeGroup.hy + activeGroup.hh, signX: -1, signY: 1 },
                ];
                return corners.map((corner) => (
                  <g key={`${corner.signX}-${corner.signY}`}>
                  <rect
                    className="diagram-group-resize-handle"
                    x={corner.x - 6}
                    y={corner.y - 6}
                    width="12"
                    height="12"
                    rx="3"
                    onPointerDown={(event) => handleGroupResizePointerDown(event, activeGroup.id, corner.signX, corner.signY)}
                  />
                  <rect
                    className="diagram-touch-handle"
                    x={corner.x - 6}
                    y={corner.y - 6}
                    width="12"
                    height="12"
                    rx="3"
                    onPointerDown={(event) => handleGroupResizePointerDown(event, activeGroup.id, corner.signX, corner.signY)}
                  />
                  </g>
                ));
              })()
            : null}

          {/* Guides and measurements are already in the space the SVG is drawn in. */}
          {guides.map((guide, index) => (
            <line
              key={`${guide.axis}-${guide.at}-${index}`}
              className="diagram-guide"
              x1={guide.axis === "x" ? guide.at : guide.from}
              y1={guide.axis === "x" ? guide.from : guide.at}
              x2={guide.axis === "x" ? guide.at : guide.to}
              y2={guide.axis === "x" ? guide.to : guide.at}
            />
          ))}

          {spacing.flatMap((hint) =>
            hint.segments.map((segment, index) => {
              const horizontal = hint.axis === "x";
              const a = horizontal ? { x: segment.start, y: segment.at } : { x: segment.at, y: segment.start };
              const b = horizontal ? { x: segment.end, y: segment.at } : { x: segment.at, y: segment.end };
              const tick = 4;
              return (
                <g key={`${hint.axis}-${index}`} className="diagram-spacing">
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
                  <line
                    x1={horizontal ? a.x : a.x - tick}
                    y1={horizontal ? a.y - tick : a.y}
                    x2={horizontal ? a.x : a.x + tick}
                    y2={horizontal ? a.y + tick : a.y}
                  />
                  <line
                    x1={horizontal ? b.x : b.x - tick}
                    y1={horizontal ? b.y - tick : b.y}
                    x2={horizontal ? b.x : b.x + tick}
                    y2={horizontal ? b.y + tick : b.y}
                  />
                  <text
                    x={(a.x + b.x) / 2}
                    y={horizontal ? a.y - 7 : (a.y + b.y) / 2}
                    textAnchor="middle"
                    dominantBaseline={horizontal ? "auto" : "central"}
                  >
                    {Math.round(hint.gap)}
                  </text>
                </g>
              );
            }),
          )}

          {groupSelectionBox ? (
            <rect
              className="diagram-group-selection"
              x={groupSelectionBox.x}
              y={groupSelectionBox.y}
              width={groupSelectionBox.width}
              height={groupSelectionBox.height}
            />
          ) : null}
          {tool === "select" && edgeWaypoints.map((point, index) => {
            const position = diagramToLayoutPoint("iso", point.x, point.y);
            const scale = viewport.width / (svgRef.current?.getBoundingClientRect().width || 800);
            return (
              <g key={index} data-edge-waypoint={index} transform={`translate(${position.x} ${position.y})`} style={{ cursor: "move" }} onPointerDown={(event) => handleWaypointPointerDown(event, index)} onDoubleClick={(event) => event.stopPropagation()}>
                <title>Drag to adjust route</title>
                <circle r={12 * scale} fill="transparent" />
                <circle r={5 * scale} fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.5 * scale} pointerEvents="none" />
              </g>
            );
          })}
          {peers.map((peer) => peer.pointer ? (
            <g
              key={peer.id}
              className="diagram-peer-pointer"
              transform={`translate(${peer.pointer.x} ${peer.pointer.y}) scale(${viewport.width / (svgRef.current?.getBoundingClientRect().width || 800)})`}
              pointerEvents="none"
            >
              <path d="M0 0L0 16L4.5 12L8 19L11 17.5L7.5 11L13 11Z" fill={peer.color} stroke="#fff" strokeWidth={1.2} />
              <text x={14} y={24} fill={peer.color} fontSize={12} fontWeight={600}>{peer.name}</text>
            </g>
          ) : null)}
        </svg>

        <div className="diagram-zoom-controls" aria-label="Zoom controls">
          <button onClick={() => zoomTo(zoom - 0.1)} aria-label="Zoom out" title="Zoom out">
            <Minus size={16} strokeWidth={1.9} />
          </button>
          <button onClick={() => zoomTo(1)} aria-label="Reset zoom" title="Reset zoom">
            {Math.round(zoom * 100)}%
          </button>
          <button onClick={() => zoomTo(zoom + 0.1)} aria-label="Zoom in" title="Zoom in">
            <Plus size={16} strokeWidth={1.9} />
          </button>
          <span />
          <button onClick={fitCanvas} aria-label="Fit canvas" title="Fit canvas">
            <Maximize size={15} strokeWidth={1.9} />
          </button>
        </div>

        <div className="diagram-toolbar" aria-label="Diagram tools">
          {tools.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                className={tool === item.id ? "active" : ""}
                title={item.label}
                aria-label={item.label}
                onClick={() => {
                  setTool(item.id);
                  setPendingFromId(null);
                }}
              >
                <Icon size={15} strokeWidth={1.9} />
              </button>
            );
          })}
          <span />
          <div className="diagram-element-menu-wrap" ref={elementMenuRef}>
            <button
              className={isElementTool(tool) ? "active" : ""}
              title="Elements"
              aria-label="Elements"
              aria-expanded={elementMenuOpen}
              onClick={() => {
                setElementMenuRendered(true);
                setElementMenuOpen((open) => !open);
              }}
            >
              <Box size={15} strokeWidth={1.9} />
              <ChevronDown size={11} strokeWidth={2} />
            </button>
            {elementMenuRendered ? (
              <div className={elementMenuOpen ? "diagram-element-menu" : "diagram-element-menu is-hidden"} aria-hidden={!elementMenuOpen}>
                {groupedElementCatalog.map((group) => (
                  <div key={group.group} className="diagram-element-menu-group">
                    <strong>{group.group}</strong>
                    {group.items.map((item) => (
                      <button
                        key={item.id}
                        className={tool === item.id ? "active" : ""}
                        onClick={() => {
                          setTool(item.id);
                          setPendingFromId(null);
                          setElementMenuOpen(false);
                        }}
                      >
                        <ElementIcon item={item} mode={liveDiagram.mode} />
                        <span>{item.label}</span>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
          {liveDiagram.mode === "iso" ? (
            <>
              <span />
              <button
                className={showGrid ? "active" : ""}
                title="Isometric grid"
                aria-label="Isometric grid"
                aria-pressed={showGrid}
                onClick={() => setShowGrid((on) => !on)}
              >
                <Grid3x3 size={15} strokeWidth={1.9} />
              </button>
            </>
          ) : null}
          <span />
          {colors.map((name) => (
            <button
              key={name}
              className={color === name ? "diagram-swatch active" : "diagram-swatch"}
              title={name}
              aria-label={name}
              style={{ backgroundColor: diagramPalette[name].stroke, color: diagramPalette[name].stroke }}
              onClick={() => setDefaultColor(name)}
            />
          ))}
        </div>

        {(selectedNode || selectedGroup || selectedNodes.length > 1 || selectedEdge) ? <button className="diagram-properties-toggle" aria-expanded={propertiesOpen} onClick={() => setPropertiesOpen(!propertiesOpen)}>{propertiesOpen ? "Close properties" : "Properties"}</button> : null}
        {selectedNode ? (
          <aside className="diagram-inspector">
            <strong>Selected</strong>
            <div className="diagram-inspector-meta">{diagramKinds[selectedNode.kind].label}</div>
            <textarea
              className="diagram-inspector-label"
              value={selectedNode.label}
              aria-label="Node label"
              rows={labelRowCount(selectedNode.label)}
              onChange={(event) => setNodeLabel(selectedNode.id, event.target.value)}
              onBlur={commitDiagram}
              onKeyDown={commitOnPlainEnter}
            />
            {showNodePalette ? (
            <div className="diagram-inspector-style">
              <span>Color</span>
              <div className="diagram-inspector-swatches">
                {showToneSwatches
                  ? diagramIconTones.map((tone) => (
                      <button
                        key={tone}
                        className={(selectedNode.tone ?? "sapphire") === tone ? "diagram-swatch active" : "diagram-swatch"}
                        title={tone}
                        aria-label={tone}
                        style={{ backgroundColor: diagramToneSwatch[tone], color: diagramToneSwatch[tone] }}
                        onClick={() => applyTone(tone)}
                      />
                    ))
                  : colors.map((name) => (
                      <button
                        key={name}
                        className={selectedNode.color === name ? "diagram-swatch active" : "diagram-swatch"}
                        title={name}
                        aria-label={name}
                        style={{ backgroundColor: diagramPalette[name].stroke, color: diagramPalette[name].stroke }}
                        onClick={() => applyColor(name)}
                      />
                    ))}
              </div>
            </div>
            ) : null}
            {selectedNodeIcon ? (
              <div className="diagram-inspector-style">
                <span>Style</span>
                <div>
                  <button className={!selectedNode.boxed ? "active" : ""} onClick={() => setSelectedIconBoxed(false)}>
                    Icon
                  </button>
                  <button className={selectedNode.boxed ? "active" : ""} onClick={() => setSelectedIconBoxed(true)}>
                    Box
                  </button>
                </div>
              </div>
            ) : null}
            {selectedNodeIcon && !selectedNode.boxed ? (
              <div className="diagram-inspector-size">
                <span>Size</span>
                <div>
                  {iconSizes.map((size) => (
                    <button
                      key={size.label}
                      className={currentIconSize(selectedNode) === size.value ? "active" : ""}
                      onClick={() => setSelectedIconSize(size.value)}
                    >
                      {size.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="diagram-inspector-style">
              <span>Label</span>
              <div>
                <button
                  className={!resolveLabelBoxed(selectedNode.labelBoxed, liveDiagram.mode) ? "active" : ""}
                  onClick={() => setSelectedNodeLabelBoxed(false)}
                >
                  Plain
                </button>
                <button
                  className={resolveLabelBoxed(selectedNode.labelBoxed, liveDiagram.mode) ? "active" : ""}
                  onClick={() => setSelectedNodeLabelBoxed(true)}
                >
                  Badge
                </button>
              </div>
            </div>
            <button onClick={duplicateSelected}>
              <Copy size={14} strokeWidth={1.9} />
              Duplicate
            </button>
            <button onClick={deleteSelected}>
              <Trash2 size={14} strokeWidth={1.9} />
              Delete node
            </button>
          </aside>
        ) : selectedGroup ? (
          <aside className="diagram-inspector">
            <strong>Group</strong>
            <div className="diagram-inspector-meta">{selectedGroup.members.length} nodes</div>
            <textarea
              className="diagram-inspector-label"
              value={selectedGroup.name ?? ""}
              aria-label="Group name"
              placeholder="Name"
              rows={1}
              onChange={(event) => renameGroup(event.target.value)}
              onBlur={commitDiagram}
              onKeyDown={commitOnPlainEnter}
            />
            <div className="diagram-inspector-style">
              <span>Color</span>
              <div className="diagram-inspector-swatches">
                {colors.map((name) => (
                  <button
                    key={name}
                    className={selectedGroup.color === name ? "diagram-swatch active" : "diagram-swatch"}
                    title={name}
                    aria-label={name}
                    style={{ backgroundColor: diagramPalette[name].stroke, color: diagramPalette[name].stroke }}
                    onClick={() => applyGroupColor(name)}
                  />
                ))}
              </div>
            </div>
            <label className="diagram-inspector-style">
              <span>Label edge</span>
              <select
                aria-label="Group label edge"
                value={selectedGroup.labelEdge ?? "top"}
                onChange={(event) => positionGroupLabel({ labelEdge: event.target.value as "top" | "right" })}
              >
                <option value="top">Top (horizontal)</option>
                <option value="right">Right (vertical)</option>
              </select>
            </label>
            <label className="diagram-inspector-style">
              <span>Label corner</span>
              <select
                aria-label="Group label corner"
                value={selectedGroup.labelAlign ?? "left"}
                onChange={(event) => positionGroupLabel({ labelAlign: event.target.value as "left" | "right" })}
              >
                <option value="left">Left / start</option>
                <option value="right">Right / end</option>
              </select>
            </label>
            <button onClick={ungroupSelected}>Ungroup</button>
          </aside>
        ) : selectedNodes.length > 1 ? (
          <aside className="diagram-inspector">
            <strong>Selected</strong>
            <div className="diagram-inspector-meta">{selectedNodes.length} nodes</div>
            <div className="diagram-inspector-style">
              <span>Color</span>
              <div className="diagram-inspector-swatches">
                {colors.map((name) => (
                  <button
                    key={name}
                    className={selectedNodes.every((node) => node.color === name) ? "diagram-swatch active" : "diagram-swatch"}
                    title={name}
                    aria-label={name}
                    style={{ backgroundColor: diagramPalette[name].stroke, color: diagramPalette[name].stroke }}
                    onClick={() => applyColor(name)}
                  />
                ))}
              </div>
            </div>
            <div className="diagram-inspector-style">
              <span>Label</span>
              <div>
                <button
                  className={selectedNodes.every((node) => node.labelBoxed === false) ? "active" : ""}
                  onClick={() => setSelectedNodeLabelBoxed(false)}
                >
                  Plain
                </button>
                <button
                  className={selectedNodes.every((node) => node.labelBoxed === true) ? "active" : ""}
                  onClick={() => setSelectedNodeLabelBoxed(true)}
                >
                  Badge
                </button>
              </div>
            </div>
            {liveDiagram.mode === "iso" ? (
              <button onClick={groupSelected}>Group</button>
            ) : null}
            <button onClick={duplicateSelected}>
              <Copy size={14} strokeWidth={1.9} />
              Duplicate
            </button>
            <button onClick={deleteSelected}>
              <Trash2 size={14} strokeWidth={1.9} />
              Delete nodes
            </button>
          </aside>
        ) : selectedEdge ? (
          <aside className="diagram-inspector">
            <strong>Selected</strong>
            <div className="diagram-inspector-meta">Connection</div>
            <textarea
              className="diagram-inspector-label"
              value={selectedEdge.label ?? ""}
              aria-label="Connection label"
              placeholder="Label"
              rows={labelRowCount(selectedEdge.label ?? "")}
              onChange={(event) => patchSelectedEdge({ label: event.target.value })}
              onBlur={commitDiagram}
              onKeyDown={commitOnPlainEnter}
            />
            <div className="diagram-inspector-style">
              <span>Color</span>
              <div className="diagram-inspector-swatches">
                {colors.map((name) => (
                  <button
                    key={name}
                    className={selectedEdge.color === name ? "diagram-swatch active" : "diagram-swatch"}
                    title={name}
                    aria-label={name}
                    style={{ backgroundColor: diagramPalette[name].stroke, color: diagramPalette[name].stroke }}
                    onClick={() => applyColor(name)}
                  />
                ))}
              </div>
            </div>
            <div className="diagram-inspector-style">
              <span>Width</span>
              <div className="diagram-inspector-three">
                {edgeWidths.map((width) => (
                  <button
                    key={width.value}
                    className={(selectedEdge.width ?? "medium") === width.value ? "active" : ""}
                    onClick={() => patchSelectedEdge({ width: width.value })}
                  >
                    {width.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="diagram-inspector-style">
              <span>Route</span>
              <div className={liveDiagram.mode === "iso" ? "diagram-inspector-four" : "diagram-inspector-three"}>
                {edgeRoutes.filter((route) => route.value !== "iso" || liveDiagram.mode === "iso").map((route) => (
                  <button
                    key={route.value}
                    className={(selectedEdge.route === "iso" && liveDiagram.mode !== "iso" ? "orthogonal" : selectedEdge.route ?? (liveDiagram.mode === "iso" ? "straight" : "orthogonal")) === route.value ? "active" : ""}
                    onClick={() => patchSelectedEdge({ route: route.value })}
                  >
                    {route.label}
                  </button>
                ))}
              </div>
            </div>
            {selectedEdge.route === "iso" || (selectedEdge.route ?? (liveDiagram.mode === "iso" ? "straight" : "orthogonal")) === "orthogonal" ? (
              <div className="diagram-inspector-style">
                <span>Corner</span>
                <div>
                  {edgeCorners.map((corner) => (
                    <button
                      key={corner.value}
                      className={(selectedEdge.corner ?? "square") === corner.value ? "active" : ""}
                      onClick={() => patchSelectedEdge({ corner: corner.value })}
                    >
                      {corner.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {selectedEdge.route === "iso" && liveDiagram.mode === "iso" && selectedEdge.waypoints?.length ? (
              <button onClick={() => patchSelectedEdge({ waypoints: undefined })}>Reset route</button>
            ) : null}
            <div className="diagram-inspector-style">
              <span>Ends</span>
              <div className="diagram-inspector-four">
                {edgeEnds.map((ends) => (
                  <button
                    key={ends.label}
                    className={edgeEndsMatch(selectedEdge, ends) ? "active" : ""}
                    onClick={() => patchSelectedEdge({ start: ends.start, end: ends.end })}
                  >
                    {ends.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="diagram-inspector-style">
              <span>Stroke</span>
              <div>
                <button className={!selectedEdge.dashed ? "active" : ""} onClick={() => patchSelectedEdge({ dashed: undefined })}>
                  Solid
                </button>
                <button className={selectedEdge.dashed ? "active" : ""} onClick={() => patchSelectedEdge({ dashed: true })}>
                  Dashed
                </button>
              </div>
            </div>
            <button onClick={deleteSelected}>
              <Trash2 size={14} strokeWidth={1.9} />
              Delete connection
            </button>
          </aside>
        ) : null}
      </div>
    </div>
  );
}

function DiagramNodeIcon({ node, mode }: { node: DiagramLayoutNode; mode: Diagram["mode"] }) {
  if (!node.icon) {
    return null;
  }
  const href = diagramIconHref(node.icon, mode, node.source.tone, node.source.color);
  if (mode === "flat") {
    const maskId = `diagram-editor-icon-mask-${safeSvgId(node.id)}`;
    return (
      <>
        <defs>
          <mask
            id={maskId}
            maskUnits="userSpaceOnUse"
            x={node.iconX}
            y={node.iconY}
            width={node.iconSize}
            height={node.iconSize}
            style={{ maskType: "alpha" }}
          >
            <image href={href} x={node.iconX} y={node.iconY} width={node.iconSize} height={node.iconSize} preserveAspectRatio="xMidYMid meet" />
          </mask>
        </defs>
        <rect
          className="diagram-node-icon diagram-node-icon-mask"
          x={node.iconX}
          y={node.iconY}
          width={node.iconSize}
          height={node.iconSize}
          fill={node.color}
          mask={`url(#${maskId})`}
        />
      </>
    );
  }
  return (
    <image
      className="diagram-node-icon"
      href={href}
      x={node.iconX}
      y={node.iconY}
      width={node.iconSize}
      height={node.iconSize}
      preserveAspectRatio="xMidYMid meet"
    />
  );
}

function ElementIcon({ item, mode }: { item: ElementCatalogItem; mode: Diagram["mode"] }) {
  if (item.iconKind) {
    const href = diagramIconHref(item.iconKind, mode);
    if (mode === "flat") {
      return (
        <span
          className="diagram-system-icon diagram-system-icon-mask"
          aria-hidden="true"
          style={{ WebkitMaskImage: `url(${href})`, maskImage: `url(${href})` }}
        />
      );
    }
    return <img className="diagram-system-icon" src={href} alt="" aria-hidden="true" loading="lazy" />;
  }
  const Icon = item.icon ?? Box;
  return <Icon className="diagram-system-icon" size={18} strokeWidth={1.9} />;
}

function safeSvgId(value: string) {
  return value.replace(/[^A-Za-z0-9_-]/g, "-");
}

function hintForTool(tool: DiagramTool, pendingFromId: string | null) {
  if (tool === "arrow") {
    return pendingFromId ? "Now click the target node" : "Click a node to start an arrow";
  }
  if (tool === "pan") {
    return "Drag to move the canvas";
  }
  if (tool === "select") {
    return "Drag to move · Delete to remove · Esc to close";
  }
  return "Click the canvas to place it";
}

function isElementTool(tool: DiagramTool): tool is DiagramKind {
  return elementCatalog.some((item) => item.id === tool);
}

type EditorViewport = {
  x: number;
  y: number;
  width: number;
  height: number;
};

function viewportFromViewBox(viewBox: string): EditorViewport {
  const [x, y, width, height] = viewBox.split(/\s+/).map(Number);
  return { x, y, width, height };
}

function screenToViewportPoint(event: { clientX: number; clientY: number }, svg: SVGSVGElement) {
  const matrix = svg.getScreenCTM();
  if (matrix) {
    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    const transformed = point.matrixTransform(matrix.inverse());
    return { x: transformed.x, y: transformed.y };
  }
  const rect = svg.getBoundingClientRect();
  const viewBox = svg.getAttribute("viewBox")?.split(/\s+/).map(Number) ?? [0, 0, rect.width, rect.height];
  return {
    x: viewBox[0] + ((event.clientX - rect.left) / Math.max(1, rect.width)) * viewBox[2],
    y: viewBox[1] + ((event.clientY - rect.top) / Math.max(1, rect.height)) * viewBox[3],
  };
}

function normalizedBox(a: { x: number; y: number }, b: { x: number; y: number }): SelectionBox {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

function boxIntersectsNode(box: SelectionBox, node: { hx: number; hy: number; hw: number; hh: number }) {
  return box.x <= node.hx + node.hw && box.x + box.width >= node.hx && box.y <= node.hy + node.hh && box.y + box.height >= node.hy;
}

function boundsForLayoutNodes(nodes: Array<{ hx: number; hy: number; hw: number; hh: number }>): SelectionBox {
  const pad = 9;
  const minX = Math.min(...nodes.map((node) => node.hx)) - pad;
  const minY = Math.min(...nodes.map((node) => node.hy)) - pad;
  const maxX = Math.max(...nodes.map((node) => node.hx + node.hw)) + pad;
  const maxY = Math.max(...nodes.map((node) => node.hy + node.hh)) + pad;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Mirrors what the rendered preview paints, so the canvas and the note agree. */
function EdgeLabelPlate({ label, x, y }: { label: string; x: number; y: number }) {
  const plate = edgeLabelPlate(label, x, y);
  return plate ? <rect className="diagram-edge-label-plate" {...plate} /> : null;
}

const inlineEdgeLabelWidth = 132;

function labelRowCount(label: string) {
  return Math.min(6, Math.max(1, label.split("\n").length));
}

/** The editor grows with the text so a wrapped label is never typed into a slit. */
function inlineLabelHeight(label: string) {
  return 8 + labelRowCount(label) * 18;
}

function inlineLabelWidth(nodeWidth: number) {
  return Math.max(56, Math.min(140, nodeWidth - 28));
}

function currentIconSize(node: DiagramNode) {
  const size = sizeForNode(node);
  return Math.max(20, Math.min(112, Math.min(size.w, size.h - 25)));
}

function edgeEndsMatch(edge: DiagramEdge, ends: { start?: DiagramEdgeEnd; end?: DiagramEdgeEnd }) {
  return (edge.start ?? "none") === (ends.start ?? "none") && (edge.end ?? "arrow") === (ends.end ?? "arrow");
}

function withCenteredNodeSize(node: DiagramNode, nextSize: { w: number; h: number }, patch: Partial<DiagramNode>) {
  const currentSize = sizeForNode(node);
  return {
    ...node,
    ...patch,
    x: Math.round(node.x + (currentSize.w - nextSize.w) / 2),
    y: Math.round(node.y + (currentSize.h - nextSize.h) / 2),
    w: nextSize.w,
    h: nextSize.h,
  };
}

/**
 * Distances have to feel the same at every zoom level, so they are expressed in screen
 * pixels and converted through the current viewBox scale. A keyboard step measured in
 * diagram units instead would shrink below a pixel when zoomed out, leaving the selection
 * apparently frozen inside the magnet's reach.
 */
const nudgeVectors: Record<string, { x: number; y: number }> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

function screenUnits(svg: SVGSVGElement | null, pixels: number) {
  const rect = svg?.getBoundingClientRect();
  const viewBoxWidth = Number(svg?.getAttribute("viewBox")?.split(/\s+/)[2]);
  if (!rect?.width || !Number.isFinite(viewBoxWidth) || viewBoxWidth <= 0) {
    return pixels;
  }
  return (pixels * viewBoxWidth) / rect.width;
}

function snapThreshold(svg: SVGSVGElement) {
  return screenUnits(svg, 6);
}

function sizeForNode(node: { kind: DiagramKind; w?: number; h?: number }) {
  const fallback = diagramKinds[node.kind] ?? diagramKinds.box;
  return { w: node.w ?? fallback.w, h: node.h ?? fallback.h };
}

function isTypingTarget(target: EventTarget | null) {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}
