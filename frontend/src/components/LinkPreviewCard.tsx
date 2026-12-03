import { useEffect, useState } from "react";
import { getLinkPreview } from "../lib/api";
import type { LinkPreview } from "../lib/api";
import { stripDiagramMarkers } from "../lib/diagram";
import type { Note } from "../types/note";

// One request per URL for the whole session; failures resolve to null so the card falls back to the bare link.
const previews = new Map<string, Promise<LinkPreview | null>>();

function loadPreview(url: string) {
  let preview = previews.get(url);
  if (!preview) {
    preview = getLinkPreview(url).catch(() => null);
    previews.set(url, preview);
  }
  return preview;
}

type LinkPreviewCardProps = {
  href: string;
  /** Set for links to another note: its title and excerpt are shown instead of fetching the page. */
  note?: Note;
};

export function LinkPreviewCard({ href, note }: LinkPreviewCardProps) {
  if (note) {
    const excerpt = stripDiagramMarkers(note.content)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 180);
    return (
      <div className="link-preview-card">
        <strong>{note.title || "Untitled"}</strong>
        {excerpt ? <p>{excerpt}</p> : null}
      </div>
    );
  }
  return <ExternalPreview href={href} />;
}

function ExternalPreview({ href }: { href: string }) {
  const [preview, setPreview] = useState<LinkPreview | null>(null);
  const external = /^https?:\/\//i.test(href);

  useEffect(() => {
    setPreview(null);
    if (!external) return;
    let active = true;
    void loadPreview(href).then((result) => {
      if (active) setPreview(result);
    });
    return () => {
      active = false;
    };
  }, [href, external]);

  let host = href;
  try {
    host = new URL(href).host;
  } catch {
    // Relative or malformed links keep their raw text.
  }

  return (
    <div className="link-preview-card">
      {preview?.image ? (
        <img
          src={preview.image}
          alt=""
          referrerPolicy="no-referrer"
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
        />
      ) : null}
      {preview?.title ? <strong>{preview.title}</strong> : null}
      {preview?.description ? <p>{preview.description}</p> : null}
      <span className="link-preview-url">
        {preview?.siteName ? `${preview.siteName} · ${host}` : href}
      </span>
    </div>
  );
}
