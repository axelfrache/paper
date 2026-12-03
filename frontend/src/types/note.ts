export type Note = {
  folderId?: string | null;
  id: string;
  title: string;
  content: string;
  tags: string[];
  favorite: boolean;
  /** The current user's access; missing on notes created before sharing existed. */
  role?: NoteRole;
  /** True when anyone besides the owner can open the note. */
  shared?: boolean;
  participants?: NoteShare[];
  createdAt: string;
  updatedAt: string;
};

export type NoteRole = "owner" | "collaborator" | "editor" | "viewer";

export type NoteShare = {
  avatarUrl?: string;
  userId: string;
  email: string;
  name: string;
  role: NoteRole;
  pending?: boolean;
};

export type NoteMessage = {
  id: number;
  authorId: string;
  authorName: string;
  body: string;
  createdAt: string;
};

export type ShareInvite = {
  noteId: string;
  noteTitle: string;
  ownerEmail: string;
  ownerName: string;
  role: Exclude<NoteRole, "owner">;
  createdAt: string;
};

export const canEditNote = (note: Pick<Note, "role">) => note.role !== "viewer";
export const ownsNote = (note: Pick<Note, "role">) =>
  !note.role || note.role === "owner";
export const canShareNote = (note: Pick<Note, "role">) =>
  ownsNote(note) || note.role === "collaborator";

export type NoteDraft = {
  title: string;
  content: string;
  tags: string[];
  favorite: boolean;
};

export type AIAction =
  | "summarize"
  | "extract_tasks"
  | "suggest_title"
  | "suggest_tags"
  | "clean_up"
  | "improve_clarity";

export type AISuggestion = {
  action: AIAction;
  text: string;
};

export type AskAnswer = {
  answer: string;
  sourceIds: string[];
};

export type AICompletion = {
  text: string;
};

export type NoteImage = {
  id: string;
  name: string;
  contentType: string;
  size: number;
  url: string;
};

export type Folder = {
  id: string;
  name: string;
  color: string;
  createdAt: string;
  updatedAt: string;
};
export type FolderDraft = Pick<Folder, "name" | "color">;
export type NoteMove = { noteId: string; folderId: string | null };
