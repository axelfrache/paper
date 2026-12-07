import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createDefaultDiagram, diagramMarkerParts, mergeDiagrams, parseDiagramMarker, serializeDiagramMarker } from "./diagram";
import { LiveNote, applyDiff, caretAt, offsetOf, type LivePeer, type LiveText } from "./live";

type Message = { t: string; e?: string; s?: number; u?: string; us?: string[] };

/** Mimics the API: one stored document per note, fan-out to other sockets, async delivery. */
class FakeServer {
  epoch = "";
  snapshot = "";
  updates: Array<{ seq: number; u: string }> = [];
  seq = 0;
  sockets = new Set<FakeSocket>();
  constructor(private saved: LiveText) {}

  connect(role: string) {
    return (_url: string) => {
      const socket = new FakeSocket(this, role);
      this.sockets.add(socket);
      later(() => this.sync(socket));
      return socket as unknown as WebSocket;
    };
  }

  sync(socket: FakeSocket) {
    socket.deliver(this.epoch
      ? { t: "sync", e: this.epoch, s: this.seq, us: [this.snapshot, ...this.updates.map((item) => item.u)], role: socket.role }
      : { t: "sync", e: "", ...this.saved, role: socket.role });
  }

  handle(socket: FakeSocket, message: Message) {
    const others = [...this.sockets].filter((item) => item !== socket);
    switch (message.t) {
      case "init":
        if (!this.epoch) {
          this.epoch = message.e!;
          this.snapshot = message.u!;
          others.forEach((item) => item.deliver({ t: "update", e: this.epoch, u: this.snapshot }));
        }
        this.sync(socket);
        break;
      case "update":
        if (socket.role === "viewer") throw new Error("viewer wrote");
        if (message.e !== this.epoch) return this.sync(socket);
        this.updates.push({ seq: ++this.seq, u: message.u! });
        socket.deliver({ t: "ack", e: this.epoch, s: this.seq });
        others.forEach((item) => item.deliver({ t: "update", e: this.epoch, s: this.seq, u: message.u }));
        break;
      case "aw":
        others.forEach((item) => item.deliver({ t: "aw", u: message.u }));
        break;
      case "sync":
        this.sync(socket);
        break;
    }
  }
}

class FakeSocket {
  readyState: number = WebSocket.OPEN;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(private server: FakeServer, readonly role: string) {}
  send(data: string) {
    if (this.readyState !== WebSocket.OPEN) return;
    const message = JSON.parse(data) as Message;
    later(() => this.server.handle(this, message));
  }
  deliver(message: object) {
    later(() => this.readyState === WebSocket.OPEN && this.onmessage?.({ data: JSON.stringify(message) }));
  }
  close(code = 1000) {
    if (this.readyState !== WebSocket.OPEN) return;
    this.readyState = WebSocket.CLOSED;
    this.server.sockets.delete(this);
    later(() => this.onclose?.({ code }));
  }
}

const later = (fn: () => void) => setTimeout(fn, 1);
const settle = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

const sessions: LiveNote[] = [];
afterEach(() => sessions.splice(0).forEach((session) => session.destroy()));

function client(server: FakeServer, name: string, role = "editor") {
  const state = { text: { title: "Plan", content: "Hello" } as LiveText, peers: [] as LivePeer[], sockets: [] as FakeSocket[] };
  const connect = server.connect(role);
  const session = new LiveNote({
    noteId: "note-1",
    user: { id: name, name },
    text: state.text,
    onText: (text) => { state.text = text; },
    onPeers: (peers) => { state.peers = peers; },
    connect: (url) => {
      const socket = connect(url) as unknown as FakeSocket;
      state.sockets.push(socket);
      return socket as unknown as WebSocket;
    },
  });
  sessions.push(session);
  return { session, state };
}

describe("LiveNote", () => {
  it("seeds one document even when two editors join at once", async () => {
    const server = new FakeServer({ title: "Plan", content: "Hello" });
    const alice = client(server, "Alice");
    const bob = client(server, "Bob");
    await settle();
    expect(alice.state.text.content).toBe("Hello");
    expect(bob.state.text.content).toBe("Hello");

    alice.session.setText({ title: "Plan", content: "Hello world" });
    bob.session.setText({ title: "Plan", content: "Oh Hello" });
    await settle();
    expect(alice.state.text.content).toBe("Oh Hello world");
    expect(bob.state.text.content).toBe("Oh Hello world");
  });

  it("shares carets that follow other people's edits", async () => {
    const server = new FakeServer({ title: "Plan", content: "Hello\nworld" });
    const alice = client(server, "Alice");
    const bob = client(server, "Bob");
    await settle();
    alice.session.setCaret({ line: 1, col: 2 });
    await settle();
    expect(bob.state.peers).toEqual([expect.objectContaining({ name: "Alice", caret: { line: 1, col: 2 } })]);

    bob.session.setText({ title: "Plan", content: "Intro\nHello\nworld" });
    await settle();
    expect(bob.state.peers[0].caret).toEqual({ line: 2, col: 2 });
  });

  it("lets a viewer follow along without writing", async () => {
    const server = new FakeServer({ title: "Plan", content: "Hello" });
    const alice = client(server, "Alice");
    const carol = client(server, "Carol", "viewer");
    await settle();
    carol.session.setText({ title: "Plan", content: "vandalized" });
    alice.session.setText({ title: "Plan", content: "Hello there" });
    await settle();
    expect(carol.state.text.content).toBe("Hello there");
  });

  it("merges edits made offline once the connection is back", async () => {
    const server = new FakeServer({ title: "Plan", content: "one two" });
    const alice = client(server, "Alice");
    const bob = client(server, "Bob");
    await settle();
    alice.state.sockets[0].close(1006);
    await settle(20);
    alice.session.setText({ title: "Plan", content: "one two three" });
    bob.session.setText({ title: "Plan", content: "zero one two" });
    await settle(800);
    expect(alice.state.text.content).toBe("zero one two three");
    expect(bob.state.text.content).toBe("zero one two three");
  });

  it("hands discussion messages to the page", async () => {
    const server = new FakeServer({ title: "Plan", content: "Hello" });
    const received: unknown[] = [];
    const connect = server.connect("viewer");
    const sockets: FakeSocket[] = [];
    sessions.push(new LiveNote({
      noteId: "note-1",
      user: { id: "carol", name: "Carol" },
      text: { title: "Plan", content: "Hello" },
      onText: () => undefined,
      onPeers: () => undefined,
      onMessage: (message) => received.push(message),
      connect: (url) => {
        const socket = connect(url) as unknown as FakeSocket;
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
    }));
    await settle();
    const chat = { id: 1, authorId: "alice", authorName: "Alice", body: "Looks good", createdAt: "2026-12-03T10:00:00Z" };
    sockets[0].deliver({ t: "msg", chat });
    await settle();
    expect(received).toEqual([chat]);
  });

  it("keeps both people's concurrent diagram edits readable", async () => {
    const base = createDefaultDiagram("flat");
    const marker = serializeDiagramMarker(base);
    const server = new FakeServer({ title: "Plan", content: `Intro\n${marker}` });
    const alice = client(server, "Alice");
    const bob = client(server, "Bob");
    await settle();
    const moved = { ...base, nodes: base.nodes.map((node) => (node.id === "n1" ? { ...node, x: 1234 } : node)) };
    const renamed = { ...base, nodes: base.nodes.map((node) => (node.id === "n3" ? { ...node, label: "Cache" } : node)) };
    alice.session.setText({ title: "Plan", content: `Intro\n${serializeDiagramMarker(moved)}` });
    bob.session.setText({ title: "Plan", content: `Intro\n${serializeDiagramMarker(renamed)}` });
    await settle();
    // Both whole markers survive side by side: nothing is corrupted, and the editors merge them with their shared base.
    const line = alice.state.text.content.split("\n")[1];
    expect(bob.state.text.content.split("\n")[1]).toBe(line);
    expect(diagramMarkerParts(line)).toHaveLength(2);
    const merged = mergeDiagrams(base, diagramMarkerParts(line).map((part) => parseDiagramMarker(`![diagram:${part}]`)!));
    expect(merged.nodes.find((node) => node.id === "n1")?.x).toBe(1234);
    expect(merged.nodes.find((node) => node.id === "n3")?.label).toBe("Cache");
  });

  it("shares who is in a diagram and where they point", async () => {
    const server = new FakeServer({ title: "Plan", content: "Hello" });
    const alice = client(server, "Alice");
    const bob = client(server, "Bob");
    await settle();
    alice.session.setDiagram({ pointer: { x: 10, y: 20 } });
    await settle();
    expect(bob.state.peers[0].diagram).toEqual({ pointer: { x: 10, y: 20 } });
    alice.session.setDiagram(null);
    await settle();
    expect(bob.state.peers[0].diagram).toBeNull();
  });

  it("undoes only the user's own edits", async () => {
    const server = new FakeServer({ title: "Plan", content: "a" });
    const alice = client(server, "Alice");
    const bob = client(server, "Bob");
    await settle();
    alice.session.setText({ title: "Plan", content: "a b" });
    await settle(600);
    bob.session.setText({ title: "Plan", content: "c a b" });
    await settle();
    expect(alice.session.undo()).toBe(true);
    await settle();
    expect(alice.state.text.content).toBe("c a");
    expect(bob.state.text.content).toBe("c a");
  });
});

describe("text helpers", () => {
  it("applies a whole-text change as a minimal edit", () => {
    const doc = new Y.Doc();
    const text = doc.getText("t");
    text.insert(0, "hello world");
    applyDiff(text, "hello brave world");
    expect(text.toString()).toBe("hello brave world");
    applyDiff(text, "hello");
    expect(text.toString()).toBe("hello");
  });

  it("rewrites a whole diagram marker line rather than part of it", () => {
    const doc = new Y.Doc();
    const text = doc.getText("t");
    text.insert(0, "a\n![diagram:abcd]\nb");
    const deltas: unknown[] = [];
    text.observe((event) => deltas.push(event.delta));
    applyDiff(text, "a\n![diagram:abXd]\nb");
    expect(text.toString()).toBe("a\n![diagram:abXd]\nb");
    expect(deltas).toEqual([[{ retain: 2 }, { delete: 15 }], [{ retain: 2 }, { insert: "![diagram:abXd]" }]]);
  });

  it("converts between carets and offsets", () => {
    expect(offsetOf("ab\ncd", { line: 1, col: 1 })).toBe(4);
    expect(caretAt("ab\ncd", 4)).toEqual({ line: 1, col: 1 });
    expect(offsetOf("ab", { line: 5, col: 0 })).toBe(2);
  });
});
