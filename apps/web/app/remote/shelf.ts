/** Reads or writes one store in one transaction; what `work` returns last is the answer. */
export type Shelf = <T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
) => Promise<T>;

/**
 * A place in this browser to keep things: an IndexedDB database with one store. The page and its
 * service worker (worker.ts) share them, so nothing here needs a window. A browser that keeps
 * nothing (some private windows) refuses, and whoever asked goes on without.
 */
export function shelf(name: string, store: string, options?: IDBObjectStoreParameters): Shelf {
  const database = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(store, options);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  return async (mode, work) => {
    const db = await database();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction(store, mode);
        const request = work(transaction.objectStore(store));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
  };
}
