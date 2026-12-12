// Minimal key/value store on IndexedDB for offline data. Every call degrades to
// a no-op when IndexedDB is unavailable (private windows, old browsers, tests),
// so callers never need to guard against it.
const DB_NAME = "paper-local";
const STORE = "kv";

let opened: Promise<IDBDatabase | null> | undefined;

function open(): Promise<IDBDatabase | null> {
  opened ??= new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opened;
}

async function run<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | undefined> {
  const db = await open();
  if (!db) return undefined;
  return new Promise((resolve) => {
    try {
      const request = action(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

export const localGet = <T>(key: string) =>
  run<T>("readonly", (store) => store.get(key));

export async function localSet(key: string, value: unknown) {
  await run("readwrite", (store) => store.put(value, key));
}

export async function localDelete(key: string) {
  await run("readwrite", (store) => store.delete(key));
}

/** Drops everything stored for this browser: used on logout and account deletion. */
export async function localClear() {
  await run("readwrite", (store) => store.clear());
}

/** Test helper: forget the opened connection so a fresh database is used. */
export function resetLocalStoreForTests() {
  opened = undefined;
}
