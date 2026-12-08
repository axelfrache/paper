import { useEffect, useRef, useState, type FormEvent } from "react";
import { Send, X } from "lucide-react";
import { ParticipantAvatar } from "./ParticipantAvatar";
import type { Note, NoteMessage } from "../types/note";

/** Discussion thread between the participants of a shared note. */
export function NoteDiscussion({
  note,
  messages,
  currentUserId,
  onSend,
  onClose,
}: {
  note: Note;
  messages: NoteMessage[];
  currentUserId: string;
  onSend: (body: string) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const listRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages.length]);

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setError("");
    try {
      await onSend(body);
      setDraft("");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not send the message",
      );
    } finally {
      setSending(false);
    }
  }

  return (
    <aside className="note-discussion" aria-label="Discussion">
      <header className="note-discussion-header">
        <span>Discussion</span>
        <button
          type="button"
          className="topbar-icon-button"
          onClick={onClose}
          aria-label="Close discussion"
          title="Close discussion"
        >
          <X size={16} />
        </button>
      </header>
      <ol ref={listRef} className="note-discussion-list" aria-live="polite">
        {messages.length === 0 ? (
          <li className="note-discussion-empty">
            No messages yet. Start the conversation.
          </li>
        ) : null}
        {messages.map((message) => {
          const person = note.participants?.find(
            (item) => item.userId === message.authorId,
          ) ?? {
            userId: message.authorId,
            name: message.authorName,
            email: "",
            role: "viewer" as const,
          };
          const mine = message.authorId === currentUserId;
          return (
            <li
              key={message.id}
              className={`note-discussion-message${mine ? " mine" : ""}`}
            >
              <ParticipantAvatar person={person} />
              <div>
                <div className="note-discussion-meta">
                  <strong>
                    {mine
                      ? "You"
                      : person.name ||
                        person.email ||
                        message.authorName ||
                        "Paper user"}
                  </strong>
                  <time dateTime={message.createdAt}>
                    {new Date(message.createdAt).toLocaleString(undefined, {
                      dateStyle: "short",
                      timeStyle: "short",
                    })}
                  </time>
                </div>
                <p>{message.body}</p>
              </div>
            </li>
          );
        })}
      </ol>
      <form
        className="note-discussion-composer"
        onSubmit={(event) => void submit(event)}
      >
        {error ? (
          <p className="note-discussion-error" role="alert">
            {error}
          </p>
        ) : null}
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              void submit();
            }
          }}
          maxLength={2000}
          rows={2}
          placeholder="Write a message…"
          aria-label="Message"
        />
        <button
          type="submit"
          className="topbar-icon-button"
          disabled={sending || !draft.trim()}
          aria-label="Send message"
          title="Send"
        >
          <Send size={16} />
        </button>
      </form>
    </aside>
  );
}
