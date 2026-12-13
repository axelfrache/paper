import { apiFetch, trackMutation } from "./pwa";
import type { Folder, FolderDraft, NoteMove } from "../types/note";
import type {
  AIAction,
  AICompletion,
  AISuggestion,
  AskAnswer,
  Note,
  NoteDraft,
  NoteImage,
  NoteMessage,
  NoteShare,
  ShareInvite,
} from "../types/note";
import type {
  AdminSettings,
  AuthConfig,
  AuthProviderInput,
  AuthProviderView,
  AuditEvent,
  AuthUser,
  InvitationInfo,
  InvitationLink,
  InvitationView,
  ManagedUser,
} from "../types/auth";

export class APIError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "APIError";
    this.status = status;
  }
}

let onUnauthorized: (() => void) | undefined;

export function registerUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
  return () => {
    if (onUnauthorized === handler) {
      onUnauthorized = undefined;
    }
  };
}

async function throwForErrorResponse(response: Response): Promise<never> {
  if (response.status === 401) {
    onUnauthorized?.();
  }
  const payload = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  throw new APIError(payload?.error ?? "Request failed", response.status);
}

async function request<T>(
  path: string,
  init?: RequestInit,
  trackWrites = true,
): Promise<T> {
  return trackMutation(trackWrites ? init?.method : undefined, async () => {
    const response = await apiFetch(path, {
      ...init,
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        ...init?.headers,
      },
    });

    if (!response.ok) {
      await throwForErrorResponse(response);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    return response.json() as Promise<T>;
  });
}

export function getAuthConfig() {
  return request<AuthConfig>("/api/auth/config");
}

export function getCurrentUser() {
  return request<AuthUser>("/api/auth/me");
}

export function loginWithPassword(email: string, password: string) {
  return request<{ redirectTo: string }>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
}

export function registerWithPassword(
  email: string,
  name: string,
  password: string,
) {
  return request<{ redirectTo: string }>("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ email, name, password }),
  });
}

export function setupInstance(input: {
  token: string;
  email: string;
  name: string;
  password: string;
}) {
  return request<{ redirectTo: string }>("/api/setup", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function listManagedUsers() {
  return request<ManagedUser[]>("/api/admin/users");
}

export function createManagedUser(input: {
  email: string;
  name: string;
  password: string;
  admin: boolean;
  mustChangePassword: boolean;
}) {
  return request<ManagedUser>("/api/admin/users", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateManagedUser(
  id: string,
  change: { admin?: boolean; disabled?: boolean },
) {
  return request<void>(`/api/admin/users/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(change),
  });
}

export function resetManagedUserPassword(
  id: string,
  password: string,
  mustChange: boolean,
) {
  return request<void>(`/api/admin/users/${encodeURIComponent(id)}/password`, {
    method: "POST",
    body: JSON.stringify({ password, mustChange }),
  });
}

export function deleteManagedUser(id: string) {
  return request<void>(`/api/admin/users/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function getAdminSettings() {
  return request<AdminSettings>("/api/admin/settings");
}

export function setRegistrationEnabled(registrationEnabled: boolean) {
  return request<AdminSettings>("/api/admin/settings", {
    method: "PUT",
    body: JSON.stringify({ registrationEnabled }),
  });
}

export function listAuthProviders() {
  return request<{ providers: AuthProviderView[]; redirectUrl: string }>(
    "/api/admin/providers",
  );
}

export function createAuthProvider(input: AuthProviderInput) {
  return request<AuthProviderView>("/api/admin/providers", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateAuthProvider(id: string, input: AuthProviderInput) {
  return request<AuthProviderView>(
    `/api/admin/providers/${encodeURIComponent(id)}`,
    { method: "PUT", body: JSON.stringify(input) },
  );
}

export function deleteAuthProvider(id: string) {
  return request<void>(`/api/admin/providers/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function checkAuthProvider(issuerUrl: string) {
  return request<{ authorizationEndpoint: string; tokenEndpoint: string }>(
    "/api/admin/providers/check",
    { method: "POST", body: JSON.stringify({ issuerUrl }) },
  );
}

export function changePassword(currentPassword: string, newPassword: string) {
  return request<void>("/api/account/password", {
    method: "POST",
    body: JSON.stringify({ currentPassword, newPassword }),
  });
}

export function listAuditEvents(limit = 100) {
  return request<AuditEvent[]>(`/api/admin/audit?limit=${limit}`);
}

export function createInvitation(input: { email: string; admin: boolean }) {
  return request<InvitationLink>("/api/admin/invitations", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function listInvitations() {
  return request<InvitationView[]>("/api/admin/invitations");
}

export function revokeInvitation(id: string) {
  return request<void>(`/api/admin/invitations/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function lookupInvitation(token: string) {
  return request<InvitationInfo>(
    `/api/invitations/${encodeURIComponent(token)}`,
  );
}

export function acceptInvitation(
  token: string,
  input: { email: string; name: string; password: string },
) {
  return request<{ redirectTo: string }>(
    `/api/invitations/${encodeURIComponent(token)}/accept`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export function logout() {
  return request<{ redirectTo: string }>("/api/auth/logout", {
    method: "POST",
  });
}

export function updateDisplayName(displayName: string) {
  return request<AuthUser>("/api/profile", {
    method: "PATCH",
    body: JSON.stringify({ displayName }),
  });
}

export async function uploadAvatar(file: File) {
  return trackMutation("POST", async () => {
    const body = new FormData();
    body.append("file", file);
    const response = await apiFetch("/api/profile/avatar", {
      method: "POST",
      body,
      credentials: "same-origin",
    });
    if (!response.ok) {
      await throwForErrorResponse(response);
    }
    return response.json() as Promise<AuthUser>;
  });
}

export function deleteAccount() {
  return request<void>("/api/account", { method: "DELETE" });
}

export function removeAvatar() {
  return request<AuthUser>("/api/profile/avatar", { method: "DELETE" });
}

export function listNotes() {
  return request<Note[]>("/api/notes");
}

export function createNote(
  draft: NoteDraft & { folderId?: string | null; id?: string },
) {
  return request<Note>("/api/notes", {
    method: "POST",
    body: JSON.stringify(draft),
  });
}

/** With expectedUpdatedAt the server refuses (409) if the note changed since that version. */
export function updateNote(
  id: string,
  draft: NoteDraft,
  expectedUpdatedAt?: string,
) {
  return request<Note>(`/api/notes/${id}`, {
    method: "PATCH",
    body: JSON.stringify(
      expectedUpdatedAt ? { ...draft, expectedUpdatedAt } : draft,
    ),
  });
}

export function listShares(noteId: string) {
  return request<NoteShare[]>(`/api/notes/${noteId}/shares`);
}

export function listMessages(noteId: string) {
  return request<NoteMessage[]>(`/api/notes/${noteId}/messages`);
}

export function postMessage(noteId: string, body: string) {
  return request<NoteMessage>(`/api/notes/${noteId}/messages`, {
    method: "POST",
    body: JSON.stringify({ body }),
  });
}

export function shareNote(
  noteId: string,
  email: string,
  role: Exclude<NoteShare["role"], "owner">,
) {
  return request<NoteShare>(`/api/notes/${noteId}/shares`, {
    method: "PUT",
    body: JSON.stringify({ email, role }),
  });
}

export type UserSuggestion = Pick<NoteShare, "userId" | "name">;

export function searchUsers(query: string) {
  return request<UserSuggestion[]>(
    `/api/users/search?q=${encodeURIComponent(query)}`,
  );
}

export function shareNoteWithUser(
  noteId: string,
  userId: string,
  role: Exclude<NoteShare["role"], "owner">,
) {
  return request<NoteShare>(`/api/notes/${noteId}/shares`, {
    method: "PUT",
    body: JSON.stringify({ userId, role }),
  });
}

export function unshareNote(noteId: string, userId: string) {
  return request<void>(
    `/api/notes/${noteId}/shares/${encodeURIComponent(userId)}`,
    {
      method: "DELETE",
    },
  );
}

export function listShareInvites() {
  return request<ShareInvite[]>("/api/share-invites");
}

export function answerShareInvite(noteId: string, accept: boolean) {
  const path = `/api/share-invites/${encodeURIComponent(noteId)}`;
  return request<void>(accept ? `${path}/accept` : path, {
    method: accept ? "POST" : "DELETE",
  });
}

export function deleteNote(id: string) {
  return request<void>(`/api/notes/${id}`, {
    method: "DELETE",
  });
}

export function restoreNote(id: string) {
  return request<Note>(`/api/notes/${id}/restore`, {
    method: "POST",
  });
}

export function searchNotes(query: string, tags: string[] = []) {
  return request<Note[]>("/api/search", {
    method: "POST",
    body: JSON.stringify({ query, tags }),
  });
}

export function assistNote(id: string, action: AIAction) {
  return request<AISuggestion>(`/api/notes/${id}/assist`, {
    method: "POST",
    body: JSON.stringify({ action }),
  });
}

export function askNotes(question: string) {
  return request<AskAnswer>("/api/notes/ask", {
    method: "POST",
    body: JSON.stringify({ question }),
  });
}

export function generateAI(prompt: string) {
  return request<AICompletion>("/api/ai/generate", {
    method: "POST",
    body: JSON.stringify({ prompt }),
  });
}

export async function uploadNoteImage(noteId: string, file: File) {
  return trackMutation("POST", async () => {
    const body = new FormData();
    body.append("file", file);
    const response = await apiFetch(
      `/api/notes/${encodeURIComponent(noteId)}/images`,
      {
        method: "POST",
        body,
        credentials: "same-origin",
      },
    );
    if (!response.ok) {
      await throwForErrorResponse(response);
    }
    return response.json() as Promise<NoteImage>;
  });
}

export function listFolders() {
  return request<Folder[]>("/api/folders");
}
export function saveFolder(draft: FolderDraft, id?: string) {
  return request<Folder>(
    id ? `/api/folders/${encodeURIComponent(id)}` : "/api/folders",
    { method: id ? "PATCH" : "POST", body: JSON.stringify(draft) },
  );
}
export function deleteFolder(id: string) {
  return request<void>(`/api/folders/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}
export function moveNotes(moves: NoteMove[]) {
  return request<void>("/api/notes/move", {
    method: "POST",
    body: JSON.stringify({ moves }),
  });
}

export function chatWithPaper(
  payload: import("./paperChat").ChatRequest,
  signal: AbortSignal,
) {
  return request<{
    text: string;
    sourceIds: string[];
    consultedSourceIds?: string[];
    citations?: { noteId: string; quote: string }[];
  }>(
    "/api/ai/chat",
    {
      method: "POST",
      body: JSON.stringify(payload),
      signal,
    },
    false,
  );
}

export function titleChat(
  payload: { question: string; answer: string },
  signal?: AbortSignal,
) {
  return request<{ title: string }>(
    "/api/ai/chat/title",
    { method: "POST", body: JSON.stringify(payload), signal },
    false,
  );
}

export type LinkPreview = {
  url: string;
  title?: string;
  description?: string;
  image?: string;
  siteName?: string;
};

export function getLinkPreview(url: string) {
  return request<LinkPreview>(
    `/api/link-preview?url=${encodeURIComponent(url)}`,
  );
}
