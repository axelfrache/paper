import * as Y from "yjs";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import type { Caret } from "./markdown/edit";
import type { NoteMessage } from "../types/note";
import { isDiagramMarker } from "./diagram";

export type LiveText = { title: string; content: string };
export type LivePoint = { x: number; y: number };
/** diagram is set while the peer has the diagram at its caret line open; pointer is where it points on the canvas. */
export type LivePeer = { clientId: number; name: string; color: string; caret: Caret | null; diagram: { pointer: LivePoint | null } | null };
export type LiveStatus = "connecting" | "live" | "offline";

type Message = {
  t: string;
  e?: string;
  s?: number;
  u?: string;
  us?: string[];
  title?: string;
  content?: string;
  role?: string;
  m?: string;
  chat?: NoteMessage;
};

export type LiveOptions = {
  noteId: string;
  user: { id: string; name: string };
  text: LiveText;
  /** local is true for undo/redo, which the caller must save like typing. */
  onText: (text: LiveText, local: boolean) => void;
  onPeers: (peers: LivePeer[]) => void;
  onStatus?: (status: LiveStatus) => void;
  /** A discussion message posted by anyone, the local user included. */
  onMessage?: (message: NoteMessage) => void;
  connect?: (url: string) => WebSocket;
};

const REMOTE = "remote";
const LOCAL = "local";
const SEND_DELAY = 50;
const CURSOR_DELAY = 80;
// Compact once this many stored updates pile up, and only those old enough to be committed everywhere.
const COMPACT_AFTER = 100;
const COMPACT_AGE = 5000;
const peerColors = ["#4965e8", "#359958", "#bc921f", "#e56926", "#9464cc", "#cc578a", "#1f9bb3"];

/** One live Yjs session for a note, synced through the API WebSocket. */
export class LiveNote {
  private doc!: Y.Doc;
  private awareness!: Awareness;
  private undoManager!: Y.UndoManager;
  private ws: WebSocket | null = null;
  private epoch = "";
  private synced = false;
  private dirtyBeforeSync = false;
  private canEdit = false;
  private text: LiveText;
  private outbox: Uint8Array[] = [];
  private sendTimer: ReturnType<typeof setTimeout> | undefined;
  private cursorTimer: ReturnType<typeof setTimeout> | undefined;
  private cursorClients = new Set<number>();
  private stored: Array<{ seq: number; at: number }> = [];
  private compactedSeq = 0;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private destroyed = false;
  private readonly color: string;

  constructor(private options: LiveOptions) {
    this.text = options.text;
    this.color = peerColors[hash(options.user.id) % peerColors.length];
    this.bind(new Y.Doc());
    this.open();
  }

  /** Records an edit made in the editor; text is the whole note after the edit. */
  setText(text: LiveText) {
    if (!this.epoch) {
      // No document yet: remember the edit and replay it once synced.
      this.dirtyBeforeSync ||= text.title !== this.text.title || text.content !== this.text.content;
      this.text = text;
      return;
    }
    if (!this.canEdit) return;
    // Offline edits still go into the document; Yjs merges them on reconnect.
    this.doc.transact(() => {
      applyDiff(this.doc.getText("title"), text.title);
      applyDiff(this.doc.getText("content"), text.content);
    }, LOCAL);
    this.text = text;
    this.emitPeers();
  }

  /** Shares the local caret, in source coordinates of the note content. */
  setCaret(caret: Caret | null) {
    const content = this.doc.getText("content");
    const cursor = caret
      ? Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(content, offsetOf(this.text.content, caret)))
      : null;
    this.awareness.setLocalStateField("cursor", cursor);
  }

  /** Shares that the diagram at the caret line is open, and where the pointer is on it; null when closed. */
  setDiagram(diagram: { pointer: LivePoint | null } | null) {
    this.awareness.setLocalStateField("diagram", diagram);
  }

  /** Undo and redo only touch this user's own edits. Returns false when there is nothing to do. */
  undo() {
    return this.canEdit && this.undoManager.undo() !== null;
  }

  redo() {
    return this.canEdit && this.undoManager.redo() !== null;
  }

  destroy() {
    this.destroyed = true;
    clearTimeout(this.retryTimer);
    this.flush();
    removeAwarenessStates(this.awareness, [this.doc.clientID], LOCAL);
    this.flushCursor();
    this.ws?.close();
    this.awareness.destroy();
    this.undoManager.destroy();
    this.doc.destroy();
  }

  private bind(doc: Y.Doc) {
    this.doc = doc;
    this.undoManager = new Y.UndoManager([doc.getText("title"), doc.getText("content")], {
      trackedOrigins: new Set([LOCAL]),
      captureTimeout: 500,
    });
    this.awareness = new Awareness(doc);
    this.awareness.setLocalState({ user: { name: this.options.user.name, color: this.color }, cursor: null });
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE || !this.canEdit) return;
      this.outbox.push(update);
      if (origin === this.undoManager) {
        this.text = readText(doc);
        this.options.onText(this.text, true);
        this.emitPeers();
      }
      clearTimeout(this.sendTimer);
      this.sendTimer = setTimeout(() => this.flush(), SEND_DELAY);
    });
    this.awareness.on("update", ({ added, updated, removed }: AwarenessChange, origin: unknown) => {
      if (origin === REMOTE) {
        // A newcomer does not know us yet: tell it where we are.
        if (added.some((id) => id !== doc.clientID)) this.queueCursor(doc.clientID);
        return;
      }
      for (const id of [...added, ...updated, ...removed]) this.queueCursor(id);
    });
    // Our own pointer moves need no re-render: only others are shown.
    this.awareness.on("change", ({ added, updated, removed }: AwarenessChange) => {
      if ([...added, ...updated, ...removed].some((id) => id !== doc.clientID)) this.emitPeers();
    });
  }

  private open() {
    if (this.destroyed) return;
    this.options.onStatus?.("connecting");
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const url = `${scheme}://${location.host}/api/notes/${encodeURIComponent(this.options.noteId)}/live`;
    const ws = (this.options.connect ?? ((target) => new WebSocket(target)))(url);
    this.ws = ws;
    ws.onmessage = (event) => this.receive(JSON.parse(String(event.data)) as Message);
    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.synced = false;
      this.options.onStatus?.("offline");
      // 1008: access revoked; reconnecting would only fail again.
      if (this.destroyed || event.code === 1008) return;
      const delay = Math.min(10000, 500 * 2 ** this.retry++);
      this.retryTimer = setTimeout(() => this.open(), delay);
    };
  }

  private send(message: Message) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  private flush() {
    clearTimeout(this.sendTimer);
    if (!this.outbox.length || !this.synced) return;
    const update = Y.mergeUpdates(this.outbox);
    this.outbox = [];
    this.send({ t: "update", e: this.epoch, u: toBase64(update) });
  }

  private queueCursor(clientId: number) {
    this.cursorClients.add(clientId);
    if (this.cursorTimer) return;
    this.cursorTimer = setTimeout(() => this.flushCursor(), CURSOR_DELAY);
  }

  private flushCursor() {
    clearTimeout(this.cursorTimer);
    this.cursorTimer = undefined;
    if (!this.cursorClients.size) return;
    // Clients of a replaced document are unknown to the current awareness.
    const clients = [...this.cursorClients].filter((id) => this.awareness.meta.has(id));
    this.cursorClients.clear();
    if (!clients.length) return;
    const update = encodeAwarenessUpdate(this.awareness, clients);
    this.send({ t: "aw", u: toBase64(update) });
  }

  private receive(message: Message) {
    switch (message.t) {
      case "sync":
        this.sync(message);
        break;
      case "update":
        if (message.e !== this.epoch || !message.u) {
          this.send({ t: "sync" });
          return;
        }
        this.applyRemote([fromBase64(message.u)]);
        this.track(message.s);
        break;
      case "ack":
        if (message.e === this.epoch) this.track(message.s);
        break;
      case "aw":
        if (message.u) applyAwarenessUpdate(this.awareness, fromBase64(message.u), REMOTE);
        break;
      case "resync":
        this.send({ t: "sync" });
        break;
      case "msg":
        if (message.chat) this.options.onMessage?.(message.chat);
        break;
    }
  }

  private sync(message: Message) {
    this.canEdit = message.role !== "viewer";
    const epoch = message.e ?? "";
    if (!epoch) {
      // No document yet: the first editor seeds one from the saved note; the server picks one seed.
      if (this.canEdit) {
        const seed = new Y.Doc();
        seed.getText("title").insert(0, message.title ?? "");
        seed.getText("content").insert(0, message.content ?? "");
        this.send({ t: "init", e: randomEpoch(), u: toBase64(Y.encodeStateAsUpdate(seed)) });
        seed.destroy();
      }
      return;
    }
    const updates = (message.us ?? []).map(fromBase64);
    const local = this.text;
    let replay = this.dirtyBeforeSync;
    if (epoch !== this.epoch) {
      // Unsent edits cannot merge into a different document: replay them as a text change.
      replay ||= this.outbox.length > 0;
      // A new document replaced ours (expired or recreated): start over from it.
      const awarenessState = this.awareness.getLocalState();
      this.undoManager.destroy();
      this.awareness.destroy();
      this.doc.destroy();
      this.bind(new Y.Doc());
      this.awareness.setLocalState(awarenessState);
      this.outbox = [];
      this.stored = [];
      this.compactedSeq = message.s ?? 0;
    }
    this.epoch = epoch;
    this.applyRemote(updates);
    const server = new Y.Doc();
    updates.forEach((update) => Y.applyUpdate(server, update));
    const missing = Y.encodeStateAsUpdate(this.doc, Y.encodeStateVector(server));
    server.destroy();
    this.synced = true;
    this.retry = 0;
    this.options.onStatus?.("live");
    this.outbox = [];
    if (this.canEdit && Y.parseUpdateMeta(missing).to.size) {
      // Same document after a reconnect: push the edits the server never got.
      this.send({ t: "update", e: epoch, u: toBase64(missing) });
    }
    this.dirtyBeforeSync = false;
    if (this.canEdit && replay && (local.title !== this.text.title || local.content !== this.text.content)) {
      this.setText(local);
      this.options.onText(this.text, true);
    }
    this.queueCursor(this.doc.clientID);
  }

  private applyRemote(updates: Uint8Array[]) {
    this.doc.transact(() => updates.forEach((update) => Y.applyUpdate(this.doc, update, REMOTE)), REMOTE);
    const text = readText(this.doc);
    if (text.title !== this.text.title || text.content !== this.text.content) {
      this.text = text;
      this.options.onText(text, false);
    }
    this.emitPeers();
  }

  private track(seq?: number) {
    if (!seq) return;
    const now = Date.now();
    this.stored.push({ seq, at: now });
    if (!this.canEdit || this.stored.length < COMPACT_AFTER) return;
    const settled = this.stored.filter((item) => now - item.at >= COMPACT_AGE);
    const upTo = Math.max(0, ...settled.map((item) => item.seq));
    if (upTo <= this.compactedSeq) return;
    this.compactedSeq = upTo;
    this.stored = this.stored.filter((item) => item.seq > upTo);
    this.send({ t: "compact", e: this.epoch, s: upTo, u: toBase64(Y.encodeStateAsUpdate(this.doc)) });
  }

  private emitPeers() {
    const peers: LivePeer[] = [];
    this.awareness.getStates().forEach((state, clientId) => {
      if (clientId === this.doc.clientID || !state.user) return;
      let caret: Caret | null = null;
      if (state.cursor) {
        const position = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(state.cursor), this.doc);
        if (position) caret = caretAt(this.text.content, position.index);
      }
      peers.push({ clientId, name: state.user.name, color: state.user.color, caret, diagram: state.diagram ?? null });
    });
    this.options.onPeers(peers);
  }
}

type AwarenessChange = { added: number[]; updated: number[]; removed: number[] };

function readText(doc: Y.Doc): LiveText {
  return { title: doc.getText("title").toString(), content: doc.getText("content").toString() };
}

/** Turns the whole-text change into one delete and one insert, keeping concurrent edits elsewhere intact. */
export function applyDiff(text: Y.Text, after: string) {
  const before = text.toString();
  if (before === after) return;
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let oldEnd = before.length;
  let newEnd = after.length;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  // A diagram marker is one encoded blob: rewrite its whole line, so concurrent edits leave two whole markers, never a corrupt mix.
  const lineAt = (index: number) => {
    const from = before.lastIndexOf("\n", index - 1) + 1;
    const to = before.indexOf("\n", index);
    return { from, to: to < 0 ? before.length : to };
  };
  const first = lineAt(start);
  if (isDiagramMarker(before.slice(first.from, first.to))) start = first.from;
  const last = lineAt(Math.max(start, oldEnd - 1));
  if (last.to > oldEnd && isDiagramMarker(before.slice(last.from, last.to))) {
    newEnd += last.to - oldEnd;
    oldEnd = last.to;
  }
  if (oldEnd > start) text.delete(start, oldEnd - start);
  if (newEnd > start) text.insert(start, after.slice(start, newEnd));
}

export function offsetOf(content: string, caret: Caret) {
  const lines = content.split("\n");
  let offset = 0;
  for (let line = 0; line < Math.min(caret.line, lines.length); line++) offset += lines[line].length + 1;
  return Math.min(content.length, offset + caret.col);
}

export function caretAt(content: string, offset: number): Caret {
  const lines = content.slice(0, offset).split("\n");
  return { line: lines.length - 1, col: lines[lines.length - 1].length };
}

function toBase64(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(value: string) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

function randomEpoch() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hash(value: string) {
  let result = 0;
  for (const char of value) result = (result * 31 + char.charCodeAt(0)) >>> 0;
  return result;
}
