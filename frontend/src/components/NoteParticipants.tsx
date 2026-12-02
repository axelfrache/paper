import { useState } from "react";
import { Users } from "lucide-react";
import type { Note, NoteShare } from "../types/note";

function ParticipantAvatar({ person }: { person: NoteShare }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const name = person.name || person.email || "Paper user";
  const hue = Array.from(person.userId).reduce(
    (hash, char) => (hash * 31 + char.charCodeAt(0)) % 360,
    0,
  );
  return (
    <span
      className="note-participant-avatar"
      style={{
        background: `hsl(${hue} 45% 88%)`,
        color: `hsl(${hue} 55% 25%)`,
      }}
    >
      {person.avatarUrl && failedUrl !== person.avatarUrl ? (
        <img
          src={person.avatarUrl}
          alt=""
          loading="lazy"
          onError={() => setFailedUrl(person.avatarUrl)}
        />
      ) : (
        name.trim().slice(0, 1).toUpperCase()
      )}
    </span>
  );
}

export function NoteParticipants({
  note,
  currentUserId,
  onOpen,
  disabled,
}: {
  note: Note;
  currentUserId?: string;
  onOpen?: () => void;
  disabled?: boolean;
}) {
  if (!note.shared && (!note.role || note.role === "owner")) return null;
  const people = (note.participants ?? []).filter(
    (person) => person.userId !== currentUserId,
  );
  const names = people
    .map((person) => person.name || person.email || "Paper user")
    .join(", ");
  const description = names ? `Shared with ${names}` : "Shared note";
  return (
    <button
      type="button"
      className="note-participants"
      title={description}
      aria-label={`${description}. Manage access to ${note.title || "Untitled"}`}
      onClick={onOpen}
      disabled={disabled || !onOpen}
    >
      <span className="note-participant-stack" aria-hidden="true">
        {people.slice(0, 3).map((person) => (
          <ParticipantAvatar key={person.userId} person={person} />
        ))}
        {people.length > 3 && (
          <span className="note-participant-overflow">
            +{people.length - 3}
          </span>
        )}
        {people.length === 0 && <Users size={14} />}
      </span>
      <span>Shared</span>
    </button>
  );
}
