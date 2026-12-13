import { clearThreads } from "./chatStorage";
import { randomId } from "./randomId";

const prefix = "paper.accountDeleted.";
const eventName = "paper:account-deleted";
const versions = new Map<string, string>();

export function accountDeletionVersion(userId: string) {
  try {
    return localStorage.getItem(prefix + userId) ?? versions.get(userId) ?? "";
  } catch {
    return versions.get(userId) ?? "";
  }
}

export function notifyAccountDeleted(userId: string) {
  const version = randomId();
  versions.set(userId, version);
  clearThreads(userId);
  try {
    localStorage.setItem(prefix + userId, version);
  } catch {}
  window.dispatchEvent(new CustomEvent(eventName, { detail: userId }));
}

export function onAccountDeleted(userId: string, callback: () => void) {
  const local = (event: Event) => {
    if ((event as CustomEvent<string>).detail === userId) callback();
  };
  const remote = (event: StorageEvent) => {
    if (
      event.key === prefix + userId &&
      event.newValue &&
      event.newValue !== event.oldValue
    ) {
      versions.set(userId, event.newValue);
      clearThreads(userId);
      callback();
    }
  };
  window.addEventListener(eventName, local);
  window.addEventListener("storage", remote);
  return () => {
    window.removeEventListener(eventName, local);
    window.removeEventListener("storage", remote);
  };
}
