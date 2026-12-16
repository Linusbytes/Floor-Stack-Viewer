// A small IndexedDB store for drawings added in this browser: the files themselves, the sheets made
// from them, and their rendered picture pyramid (so a reload shows them at once). Nothing leaves the browser.
const NAME = 'floor-stack-viewer-local';
const VERSION = 2; // 2: markups
export type StoreName = 'files' | 'sheets' | 'tiles' | 'markups';

let dbp: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
      if (!db.objectStoreNames.contains('sheets')) db.createObjectStore('sheets');
      if (!db.objectStoreNames.contains('tiles')) db.createObjectStore('tiles');
      if (!db.objectStoreNames.contains('markups')) db.createObjectStore('markups');
    };
    req.onsuccess = () => {
      // a newer version of the app in another tab needs the database to itself for a moment
      req.result.onversionchange = () => {
        req.result.close();
        dbp = null;
      };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('local storage is blocked by another tab'));
  });
  dbp.catch(() => (dbp = null));
  return dbp;
}

function run<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        let req: IDBRequest<T> | void;
        try { req = fn(tx.objectStore(store)); }
        catch (err) { tx.abort(); reject(err); return; }
        tx.oncomplete = () => resolve(req ? req.result : (undefined as T));
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error('aborted'));
      }),
  );
}

/** Read and change drawing metadata and its blobs as one committed operation. */
export async function drawingTransaction(
  update: (records: import('./project.ts').LocalRecord[], sheets: IDBObjectStore, files: IDBObjectStore, tiles: IDBObjectStore) => void,
): Promise<void> {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['files', 'sheets', 'tiles'], 'readwrite');
    const sheets = tx.objectStore('sheets');
    const request = sheets.getAll();
    request.onsuccess = () => {
      try { update(request.result, sheets, tx.objectStore('files'), tx.objectStore('tiles')); }
      catch (err) { tx.abort(); reject(err); }
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Drawing changes could not be saved'));
  });
}

export const idb = {
  available: typeof indexedDB !== 'undefined',
  get<T>(store: StoreName, key: string): Promise<T | undefined> {
    return run<T>(store, 'readonly', (s) => s.get(key) as IDBRequest<T>);
  },
  put(store: StoreName, key: string, value: unknown): Promise<void> {
    return run<void>(store, 'readwrite', (s) => void s.put(value, key));
  },
  del(store: StoreName, key: string): Promise<void> {
    return run<void>(store, 'readwrite', (s) => void s.delete(key));
  },
  /** Several writes and deletes as one step: all of them happen, or none. */
  batch(store: StoreName, puts: [string, unknown][], dels: string[] = []): Promise<void> {
    return run<void>(store, 'readwrite', (s) => {
      for (const [k, v] of puts) s.put(v, k);
      for (const k of dels) s.delete(k);
    });
  },
  /** Deletes every key starting with prefix. */
  delPrefix(store: StoreName, prefix: string): Promise<void> {
    return run<void>(store, 'readwrite', (s) => void s.delete(IDBKeyRange.bound(prefix, prefix + '￿')));
  },
  /** All values whose key starts with prefix. */
  all<T>(store: StoreName, prefix: string): Promise<T[]> {
    return run<T[]>(store, 'readonly', (s) => s.getAll(IDBKeyRange.bound(prefix, prefix + '￿')) as IDBRequest<T[]>);
  },
  keys(store: StoreName, prefix: string): Promise<string[]> {
    return run<string[]>(store, 'readonly', (s) => s.getAllKeys(IDBKeyRange.bound(prefix, prefix + '￿')) as IDBRequest<string[]>);
  },
};

/** Asks the browser not to clear this site's storage under pressure (best effort). */
export function persist(): void {
  void navigator.storage?.persist?.().catch(() => {});
}
