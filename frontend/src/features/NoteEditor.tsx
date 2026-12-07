import { ActionMenu } from "../components/ActionMenu";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import {
  PanelLeftClose,
  PanelLeftOpen,
  MoreHorizontal,
  ArrowLeft,
  Moon,
  Redo2,
  Search,
  Sparkles,
  Star,
  Sun,
  Trash2,
  Undo2,
  Users,
} from "lucide-react";
import { downloadNoteMarkdown, printNote } from "../lib/noteExport";
import { DiagramEditor } from "../components/DiagramEditor";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { LocalGraph } from "../components/LocalGraph";
import { BotAvatar } from "../components/BotAvatar";
import {
  replaceDiagramMarkerAtLine,
  serializeDiagramMarker,
  stripDiagramMarkers,
} from "../lib/diagram";
import { canEditNote, ownsNote, type AIAction, type Note, type NoteImage } from "../types/note";
import { MarkdownView } from "../components/MarkdownView";
import type { LivePeer } from "../lib/live";
import type { Caret } from "../lib/markdown/edit";
import type { Diagram } from "../lib/diagram";

type NoteEditorProps = {
  folderControl?: ReactNode;
  listHidden?: boolean;
  onToggleList?: () => void;
  note: Note | null;
  tagDraft: string;
  assistantBusy?: boolean;
  assistantUnread?: boolean;
  assistantOpen?: boolean;
  onOpenAssistant: () => void;
  titleFocusRequest: { noteId: string; token: number } | null;
  contentFocusRequest: { noteId: string; token: number } | null;
  onTitleChange: (title: string) => void;
  onContentChange: (content: string) => void;
  onSave?: () => Promise<void>;
  onUploadImage: (file: File) => Promise<NoteImage>;
  notes?: Note[];
  onOpenNote?: (noteId: string) => void;
  onTagDraftChange: (tag: string) => void;
  onAddTag: () => void;
  onRemoveTag: (tag: string) => void;
  onToggleFavorite: () => void;
  onDelete: () => void;
  onShare?: () => void;
  /** People editing this note right now. */
  peers?: LivePeer[];
  onCaretChange?: (caret: Caret) => void;
  onSearch: () => void;
  onToggleTheme: () => void;
  onFocusNoteList: () => void;
  onBackToNotes: () => void;
  onAssist: (action: AIAction) => void;
  onCaretLineChange: (line: number) => void;
  onUndo: () => void;
  onRedo: () => void;
  aiEnabled: boolean;
  theme: "light" | "dark";
};

const aiActions: Array<{ action: AIAction; label: string; hint: string }> = [
  { action: "summarize", label: "Summarize", hint: "Condense this note" },
  { action: "extract_tasks", label: "Extract tasks", hint: "Pull out action items" },
  { action: "suggest_title", label: "Suggest title", hint: "Name this note" },
  { action: "suggest_tags", label: "Suggest tags", hint: "Tag automatically" },
  { action: "clean_up", label: "Clean up", hint: "Tidy raw text" },
];

const diagramAction = { label: "Diagram", hint: "Sketch this note as a diagram" };

type ContentFocusTarget = {
  key: string;
  placement: "start" | "end" | "last";
};

type DiagramEditTarget = {
  noteId: string;
  line: number;
  diagram: Diagram;
};

/** The bubble animates in once per session, not on every note switch. */
let bubbleSeen = false;

export function NoteEditor({
  folderControl,
  listHidden,
  onToggleList,
  note,
  tagDraft,
  assistantBusy = false,
  assistantUnread = false,
  assistantOpen = false,
  onOpenAssistant,
  titleFocusRequest,
  contentFocusRequest,
  onTitleChange,
  onContentChange,
  onSave,
  onUploadImage,
  notes = [],
  onOpenNote,
  onTagDraftChange,
  onAddTag,
  onRemoveTag,
  onToggleFavorite,
  onDelete,
  onShare,
  peers = [],
  onCaretChange,
  onSearch,
  onToggleTheme,
  onFocusNoteList,
  onBackToNotes,
  onAssist,
  onCaretLineChange,
  onUndo,
  onRedo,
  aiEnabled,
  theme,
}: NoteEditorProps) {
  const titleRef = useRef<HTMLInputElement | null>(null);
  const tagInputRef = useRef<HTMLInputElement | null>(null);
  const handledTitleFocusTokenRef = useRef(0);
  const handledContentFocusTokenRef = useRef(0);
  const localContentFocusTokenRef = useRef(0);
  const latestContentRef = useRef(note?.content ?? "");
  const [contentFocusTarget, setContentFocusTarget] = useState<ContentFocusTarget | null>(null);
  const [diagramEdit, setDiagramEdit] = useState<DiagramEditTarget | null>(null);
  const diagramTargetRef = useRef<DiagramEditTarget | null>(null);
  const [diagramDescribeRequest, setDiagramDescribeRequest] = useState<{
    key: string;
    prompt: string;
  } | null>(null);

  useEffect(() => {
    latestContentRef.current = note?.content ?? "";
  }, [note?.content]);

  useEffect(() => {
    if (diagramEdit && note?.id !== diagramEdit.noteId) {
      setDiagramEdit(null);
    }
  }, [diagramEdit, note?.id]);

  useEffect(() => {
    if (
      !note ||
      !titleFocusRequest ||
      titleFocusRequest.noteId !== note.id ||
      handledTitleFocusTokenRef.current === titleFocusRequest.token
    ) {
      return;
    }

    handledTitleFocusTokenRef.current = titleFocusRequest.token;
    window.requestAnimationFrame(() => {
      const title = titleRef.current;
      if (!title) {
        return;
      }
      title.focus();
      title.setSelectionRange(title.value.length, title.value.length);
    });
  }, [note?.id, titleFocusRequest]);

  useEffect(() => {
    if (
      !note ||
      !contentFocusRequest ||
      contentFocusRequest.noteId !== note.id ||
      handledContentFocusTokenRef.current === contentFocusRequest.token
    ) {
      return;
    }

    handledContentFocusTokenRef.current = contentFocusRequest.token;
    setContentFocusTarget({ key: `external-${contentFocusRequest.token}`, placement: "last" });
  }, [contentFocusRequest, note?.id]);

  const focusTitleEnd = () => {
    const title = titleRef.current;
    if (!title) {
      return;
    }
    title.focus();
    title.setSelectionRange(title.value.length, title.value.length);
  };

  const focusTags = () => {
    tagInputRef.current?.focus();
  };

  const focusContent = (placement: ContentFocusTarget["placement"]) => {
    localContentFocusTokenRef.current += 1;
    setContentFocusTarget({ key: `local-${localContentFocusTokenRef.current}`, placement });
  };

  const openDiagram = (line: number, diagram: Diagram) => {
    if (!note) {
      return;
    }
    diagramTargetRef.current = { noteId: note.id, line, diagram };
    setDiagramEdit(diagramTargetRef.current);
  };

  const closeDiagram = () => {
    setDiagramEdit(null);
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest(".markdown-editor")) {
      active.blur();
    }
  };

  const changeDiagram = (diagram: Diagram) => {
    const target = diagramTargetRef.current;
    if (!target) return;
    const content = latestContentRef.current;
    const lines = content.split("\n");
    const marker = serializeDiagramMarker(target.diagram);
    let line = target.line;
    if (lines[line]?.trim() !== marker) {
      const matches = lines.flatMap((source, index) => source.trim() === marker ? [index] : []);
      if (matches.length !== 1) {
        throw new Error("The diagram changed in the note. Your edits are still open; restore its original block before retrying.");
      }
      line = matches[0];
    }
    const nextContent = replaceDiagramMarkerAtLine(content, line, diagram);
    onContentChange(nextContent);
    latestContentRef.current = nextContent;
    const next = { ...target, line, diagram };
    diagramTargetRef.current = next;
    setDiagramEdit(next);
  };

  const [bubbleEnter] = useState(() => !bubbleSeen);
  useEffect(() => {
    if (aiEnabled) bubbleSeen = true;
  }, [aiEnabled]);
  const assistantBubble = aiEnabled && (
    <button
      type="button"
      className={`assistant-bubble${assistantOpen ? " open" : ""}${bubbleEnter ? " enter" : ""}`}
      aria-label={assistantOpen ? "Minimize Ask Paper" : "Ask Paper"}
      aria-expanded={assistantOpen}
      onPointerDown={(event) => event.preventDefault()}
      onClick={onOpenAssistant}
    >
      <BotAvatar
        size={38}
        theme={theme}
        state={assistantBusy ? "thinking" : assistantUnread ? "notify" : "idle"}
      />
      {assistantUnread && (
        <span className="assistant-bubble-dot" aria-label="New response" />
      )}
    </button>
  );

  if (!note) {
    return (
      <main className="editor-shell">
        <EditorTopbar
          listHidden={listHidden}
          onToggleList={onToggleList}
          label="No note selected"
          favorite={false}
          disabledNoteActions
          onToggleFavorite={onToggleFavorite}
          onToggleTheme={onToggleTheme}
          onSearch={onSearch}
          onDelete={onDelete}
          theme={theme}
          onBackToNotes={onBackToNotes}
        />
        <div className="empty-editor">Select or create a note.</div>
        {assistantBubble}
      </main>
    );
  }

  const readOnly = !canEditNote(note);
  return (
    <main className="editor-shell">
      <EditorTopbar
        listHidden={listHidden}
        onToggleList={onToggleList}
        label={`${ownsNote(note) ? "" : `Shared · ${note.role} · `}Edited ${formatRelative(note.updatedAt)}`}
        favorite={note.favorite}
        ownerActions={ownsNote(note)}
        onShare={onShare}
        onExportMarkdown={() => downloadNoteMarkdown(note)}
        onExportPdf={() => void printNote(note)}
        presence={peers.length ? (
          <div className="live-peers" aria-label={`Also here: ${peers.map((peer) => peer.name).join(", ")}`}>
            {peers.map((peer) => (
              <span key={peer.clientId} className="live-peer" style={{ background: peer.color }} tabIndex={0} role="img" aria-label={peer.name}>
                {peer.name.slice(0, 1).toUpperCase()}
                <span className="live-peer-label" aria-hidden="true">{peer.name}</span>
              </span>
            ))}
          </div>
        ) : null}
        onToggleFavorite={onToggleFavorite}
        onToggleTheme={onToggleTheme}
        onSearch={onSearch}
        onDelete={onDelete}
        onUndo={onUndo}
        onRedo={onRedo}
        theme={theme}
        onBackToNotes={onBackToNotes}
      />

      <div className="editor-scroll">
        <div className="editor-document">
          {folderControl}
          <input
            ref={titleRef}
            className="editor-title"
            value={note.title}
            readOnly={readOnly}
            onChange={(event) => onTitleChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
                return;
              }
              if (event.key === "ArrowLeft" && isInputAtStart(event.currentTarget)) {
                event.preventDefault();
                onFocusNoteList();
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                focusTags();
              }
            }}
            placeholder="Untitled"
          />

          <div
            className="tag-row"
            onKeyDown={(event) => {
              if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
                return;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                focusTitleEnd();
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                focusContent("start");
              } else if (event.key === "ArrowLeft" && isTagRowAtStart(event.target)) {
                event.preventDefault();
                onFocusNoteList();
              }
            }}
          >
            {note.tags.map((tag) => (
              <button key={tag} className="tag-chip" disabled={readOnly} onClick={() => onRemoveTag(tag)}>
                <span>#{tag}</span>
                {readOnly ? null : <em>×</em>}
              </button>
            ))}
            {readOnly ? null : <input
              ref={tagInputRef}
              value={tagDraft}
              onChange={(event) => onTagDraftChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  onAddTag();
                }
              }}
              placeholder="add tag"
              list="tag-suggestions"
            />}
            {readOnly ? null : <datalist id="tag-suggestions">
              {[...new Set(notes.flatMap((item) => item.tags))]
                .filter((tag) => !note.tags.includes(tag))
                .sort()
                .map((tag) => <option key={tag} value={tag} />)}
            </datalist>}
          </div>

          {readOnly ? (
            <MarkdownView text={note.content} className="editor-readonly-content" notes={notes} />
          ) : <MarkdownEditor
            key={note.id}
            value={note.content}
            onChange={onContentChange}
            onUploadImage={onUploadImage}
            onAssist={onAssist}
            aiEnabled={aiEnabled}
            onUndo={onUndo}
            onRedo={onRedo}
            onCaretLineChange={onCaretLineChange}
            focusRequest={contentFocusTarget}
            onFocusPrevious={focusTags}
            onFocusNoteList={onFocusNoteList}
            onOpenDiagram={openDiagram}
            notes={notes}
            onOpenNote={onOpenNote}
            exportTitle={note.title}
            diagramDescribeRequest={diagramDescribeRequest}
            placeholder="Start writing... press / to insert a block"
            remoteCursors={peers.map((peer) => ({ id: peer.clientId, name: peer.name, color: peer.color, caret: peer.caret }))}
            onCaretChange={onCaretChange}
          />}
          {onOpenNote ? (
            <LocalGraph notes={notes} noteId={note.id} onOpenNote={onOpenNote} />
          ) : null}
        </div>
      </div>

      <footer className="ai-bar">
        {aiEnabled ? (
          <details className="ai-bar-menu">
            <summary aria-label="AI actions" title="AI actions">
              <Sparkles size={15} strokeWidth={1.9} />
              <span>Actions</span>
            </summary>
            <div>
              {aiActions.map((action) => (
                <button
                  key={action.action}
                  type="button"
                  disabled={assistantBusy}
                  onClick={(event) => {
                    event.currentTarget.closest("details")?.removeAttribute("open");
                    onAssist(action.action);
                  }}
                >
                  {action.label}
                </button>
              ))}
              <button
                type="button"
                disabled={assistantBusy}
                onClick={(event) => {
                  event.currentTarget.closest("details")?.removeAttribute("open");
                  openDiagramDescribe(note, setDiagramDescribeRequest);
                }}
              >
                {diagramAction.label}
              </button>
            </div>
          </details>
        ) : null}
        <span className="ai-bar-count">{wordCount(note.content)}</span>
      </footer>
      {assistantBubble}

      {diagramEdit && diagramEdit.noteId === note.id ? (
        <DiagramEditor
          diagram={diagramEdit.diagram}
          onChange={changeDiagram}
          onClose={closeDiagram}
          onSave={onSave}
          title={note.title}
          aiEnabled={aiEnabled}
        />
      ) : null}
    </main>
  );
}

function EditorTopbar({
  listHidden,
  onToggleList,
  label,
  favorite,
  disabledNoteActions = false,
  ownerActions = true,
  onShare,
  onExportMarkdown,
  onExportPdf,
  presence,
  onToggleFavorite,
  onToggleTheme,
  onSearch,
  onDelete,
  onUndo,
  onRedo,
  theme,
  onBackToNotes,
}: {
  listHidden?: boolean;
  onToggleList?: () => void;
  label: string;
  favorite: boolean;
  disabledNoteActions?: boolean;
  ownerActions?: boolean;
  onShare?: () => void;
  onExportMarkdown?: () => void;
  onExportPdf?: () => void;
  presence?: ReactNode;
  onToggleFavorite: () => void;
  onToggleTheme: () => void;
  onSearch: () => void;
  onDelete: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  theme: "light" | "dark";
  onBackToNotes: () => void;
}) {
  const [actions, setActions] = useState<{x: number; y: number} | null>(null);
  const run = (action: () => void) => { setActions(null); action(); };
  return (
    <header className="editor-topbar">
      <button className="editor-back-button" type="button" onClick={onBackToNotes} aria-label="Back to notes">
        <ArrowLeft size={16} strokeWidth={1.9} />
      </button>
      {onToggleList ? (
        <button
          className="editor-list-toggle topbar-icon-button"
          onClick={onToggleList}
          aria-label={listHidden ? "Show note list" : "Hide note list"}
          title={listHidden ? "Show note list" : "Hide note list"}
        >
          {listHidden ? (
            <PanelLeftOpen size={18} />
          ) : (
            <PanelLeftClose size={18} />
          )}
        </button>
      ) : null}
      <span>{label}</span>
      {presence}
      {onUndo && onRedo ? (
        <div className="editor-topbar-history">
          <button className="topbar-icon-button" type="button" onClick={onUndo} title="Undo  Ctrl+Z" aria-label="Undo">
            <Undo2 size={14} strokeWidth={1.9} />
          </button>
          <button className="topbar-icon-button" type="button" onClick={onRedo} title="Redo  Ctrl+Shift+Z" aria-label="Redo">
            <Redo2 size={14} strokeWidth={1.9} />
          </button>
        </div>
      ) : null}
      <div className="editor-desktop-actions">
        {onShare ? (
          <button className="topbar-button" onClick={onShare} aria-label="Share" title="Share">
            <Users size={14} strokeWidth={1.9} />
            <span>Share</span>
          </button>
        ) : null}
        {ownerActions ? <button
          className={favorite ? "topbar-button favorite" : "topbar-button"}
          onClick={onToggleFavorite}
          disabled={disabledNoteActions}
          aria-label="Favorite"
          title="Favorite"
        >
          <Star size={14} fill={favorite ? "currentColor" : "none"} strokeWidth={1.9} />
          <span>Favorite</span>
        </button> : null}
        <button
          className="topbar-icon-button"
          onClick={onToggleTheme}
          title={`${theme === "dark" ? "Switch to light" : "Switch to dark"}  ⌘⇧L`}
          aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
        >
          {theme === "dark" ? (
            <Sun size={14} strokeWidth={1.9} />
          ) : (
            <Moon size={14} strokeWidth={1.9} />
          )}
        </button>
        <button className="topbar-button" onClick={onSearch} aria-label="Search" title="Search">
          <Search size={14} strokeWidth={1.9} />
          <span>Search</span> <kbd>⌘K</kbd>
        </button>
        {ownerActions ? <button className="topbar-button danger" onClick={onDelete} disabled={disabledNoteActions} aria-label="Delete" title="Delete">
          <Trash2 size={14} strokeWidth={1.9} />
          <span>Delete</span>
        </button> : null}
      </div>
      <button
        className="editor-mobile-actions topbar-button"
        aria-label="Note actions"
        aria-haspopup="menu"
        aria-expanded={actions !== null}
        onClick={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          setActions({ x: bounds.right, y: bounds.bottom });
        }}
      >
        <MoreHorizontal size={20} />
      </button>
      {actions ? (
        <ActionMenu
          {...actions}
          label="Note actions"
          onClose={() => setActions(null)}
        >
          {onShare ? (
            <button role="menuitem" onClick={() => run(onShare)}>
              Share
            </button>
          ) : null}
          {ownerActions ? <button
            role="menuitem"
            disabled={disabledNoteActions}
            onClick={() => run(onToggleFavorite)}
          >
            {favorite ? "Remove favorite" : "Add to favorites"}
          </button> : null}
          {onExportMarkdown ? (
            <button role="menuitem" onClick={() => run(onExportMarkdown)}>
              Export as Markdown
            </button>
          ) : null}
          {onExportPdf ? (
            <button role="menuitem" onClick={() => run(onExportPdf)}>
              Export as PDF
            </button>
          ) : null}
          <button role="menuitem" onClick={() => run(onSearch)}>
            Search notes
          </button>
          <button role="menuitem" onClick={() => run(onToggleTheme)}>
            {theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          </button>
          {ownerActions ? <button
            role="menuitem"
            className="danger"
            disabled={disabledNoteActions}
            onClick={() => {
              if (window.confirm("Delete this note?")) run(onDelete);
            }}
          >
            Delete note
          </button> : null}
        </ActionMenu>
      ) : null}
    </header>
  );
}

function openDiagramDescribe(
  note: Note,
  setRequest: (request: { key: string; prompt: string }) => void,
) {
  setRequest({
    key: `${note.id}-${Date.now()}`,
    prompt: diagramPromptForNote(note),
  });
}

function diagramPromptForNote(note: Note) {
  const content = stripDiagramMarkers(note.content).trim();
  return [
    note.title.trim() ? `Title: ${note.title.trim()}` : "",
    note.tags.length ? `Tags: ${note.tags.join(", ")}` : "",
    content ? `Content:\n${content}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function wordCount(content: string) {
  const cleanContent = stripDiagramMarkers(content);
  const count = cleanContent.trim() ? cleanContent.trim().split(/\s+/).length : 0;
  return count ? `${count} words` : "";
}

function isInputAtStart(input: HTMLInputElement) {
  return input.selectionStart === 0 && input.selectionEnd === 0;
}

function isTagRowAtStart(target: EventTarget) {
  if (target instanceof HTMLInputElement) {
    return isInputAtStart(target);
  }
  return target instanceof HTMLElement && Boolean(target.closest(".tag-chip"));
}

function formatRelative(value: string) {
  const diff = Date.now() - new Date(value).getTime();
  const minutes = Math.max(0, Math.round(diff / 60000));
  if (minutes < 1) {
    return "just now";
  }
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  return `${Math.floor(hours / 24)}d ago`;
}
