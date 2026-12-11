import type { CatalogData, UserState } from '../types/catalog';

const DB_NAME = 'comicvault-db';
const DB_VERSION = 1;

const STORES = {
  CATALOG: 'catalog',
  COVERS: 'covers',
  DRIVE_IDS: 'driveIds',
  USER_STATE: 'userState',
} as const;

export interface CachedCatalogRecord {
  key: 'current';
  data: CatalogData;
  modifiedTime: string;
  rootFolderId: string;
}

interface CoverRecord {
  coverPath: string;
  blob: Blob;
  updatedAt: number;
}

interface DriveIdRecord {
  relativePath: string;
  fileId: string;
  updatedAt: number;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORES.CATALOG)) {
        db.createObjectStore(STORES.CATALOG, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORES.COVERS)) {
        db.createObjectStore(STORES.COVERS, { keyPath: 'coverPath' });
      }
      if (!db.objectStoreNames.contains(STORES.DRIVE_IDS)) {
        db.createObjectStore(STORES.DRIVE_IDS, { keyPath: 'relativePath' });
      }
      if (!db.objectStoreNames.contains(STORES.USER_STATE)) {
        db.createObjectStore(STORES.USER_STATE, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idbGet<T>(storeName: string, key: string): Promise<T | undefined> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut<T>(storeName: string, value: T): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.put(value);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function getCachedCatalog(): Promise<CachedCatalogRecord | undefined> {
  return idbGet<CachedCatalogRecord>(STORES.CATALOG, 'current');
}

export async function saveCachedCatalog(record: Omit<CachedCatalogRecord, 'key'>): Promise<void> {
  await idbPut<CachedCatalogRecord>(STORES.CATALOG, { key: 'current', ...record });
}

export async function getCachedCoverBlob(coverPath: string): Promise<Blob | undefined> {
  const record = await idbGet<CoverRecord>(STORES.COVERS, coverPath);
  return record?.blob;
}

export async function saveCachedCoverBlob(coverPath: string, blob: Blob): Promise<void> {
  await idbPut<CoverRecord>(STORES.COVERS, {
    coverPath,
    blob,
    updatedAt: Date.now(),
  });
}

function makeScopedDriveKey(rootFolderId: string, relativePath: string): string {
  return `${rootFolderId}::${relativePath}`;
}

export async function getCachedDriveId(
  rootFolderId: string,
  relativePath: string,
): Promise<string | undefined> {
  const record = await idbGet<DriveIdRecord>(
    STORES.DRIVE_IDS,
    makeScopedDriveKey(rootFolderId, relativePath),
  );
  return record?.fileId;
}

export async function saveCachedDriveId(
  rootFolderId: string,
  relativePath: string,
  fileId: string,
): Promise<void> {
  await idbPut<DriveIdRecord>(STORES.DRIVE_IDS, {
    relativePath: makeScopedDriveKey(rootFolderId, relativePath),
    fileId,
    updatedAt: Date.now(),
  });
}

export async function invalidateDrivePathAndAncestors(
  rootFolderId: string,
  relativePath: string,
): Promise<void> {
  const segments = relativePath.split('/').filter(Boolean);
  if (segments.length === 0) return;

  const db = await openDatabase();
  const keysToDelete: string[] = [];
  let acc = '';
  for (const seg of segments) {
    acc = acc ? `${acc}/${seg}` : seg;
    keysToDelete.push(makeScopedDriveKey(rootFolderId, acc));
  }

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORES.DRIVE_IDS, 'readwrite');
    const store = tx.objectStore(STORES.DRIVE_IDS);
    for (const key of keysToDelete) {
      store.delete(key);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getLocalUserState(): Promise<UserState | undefined> {
  const record = await idbGet<{ key: string; state: UserState }>(STORES.USER_STATE, 'current');
  return record?.state;
}

export async function saveLocalUserState(state: UserState): Promise<void> {
  await idbPut(STORES.USER_STATE, { key: 'current', state });
}

export async function clearAllLocalCache(): Promise<void> {
  const db = await openDatabase();
  const storeNames = [STORES.CATALOG, STORES.COVERS, STORES.DRIVE_IDS];
  await Promise.all(
    storeNames.map(
      (name) =>
        new Promise<void>((resolve, reject) => {
          const tx = db.transaction(name, 'readwrite');
          const req = tx.objectStore(name).clear();
          req.onsuccess = () => resolve();
          req.onerror = () => reject(req.error);
        }),
    ),
  );
}
