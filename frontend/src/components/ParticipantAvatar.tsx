import { useState } from "react";
import type { NoteShare } from "../types/note";

export function ParticipantAvatar({
  person,
  variant = "note",
}: {
  person: NoteShare;
  variant?: "note" | "dialog";
}) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const name = person.name || person.email || "Paper user";
  const hue = Array.from(person.userId).reduce(
    (hash, char) => (hash * 31 + char.charCodeAt(0)) % 360,
    0,
  );
  return (
    <span
      aria-hidden="true"
      className={
        variant === "note"
          ? "note-participant-avatar"
          : `share-avatar${person.role === "owner" ? " share-avatar-owner" : ""}`
      }
      style={
        variant === "note"
          ? {
              background: `hsl(${hue} 45% 88%)`,
              color: `hsl(${hue} 55% 25%)`,
            }
          : undefined
      }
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
