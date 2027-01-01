/** Minimal promise wrappers around IndexedDB, no runtime dependency. */

export function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

export function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export function openDatabase(
  name: string,
  version: number,
  upgrade: (db: IDBDatabase, transaction: IDBTransaction | null, oldVersion: number) => void,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);
    let blockedTimer: ReturnType<typeof setTimeout> | null = null;

    request.onupgradeneeded = (event) => upgrade(request.result, request.transaction, event.oldVersion);
    request.onsuccess = () => {
      if (blockedTimer) clearTimeout(blockedTimer);
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => {
      if (blockedTimer) clearTimeout(blockedTimer);
      reject(request.error ?? new Error("Could not open IndexedDB"));
    };
    request.onblocked = () => {
      // Another tab holds an old connection. Do not hang forever: the UI can
      // show an actionable error and the user can reload the other tab.
      console.warn("[aftersee] IndexedDB upgrade blocked by another tab");
      if (!blockedTimer) {
        blockedTimer = setTimeout(() => {
          reject(new Error("The archive changed in another tab. Close or reload it and try again."));
        }, 5_000);
      }
    };
  });
}
