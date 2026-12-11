import type { CatalogData, CatalogFile, UserState } from '../types/catalog';
import {
  getCachedCatalog,
  getCachedCoverBlob,
  getCachedDriveId,
  invalidateDrivePathAndAncestors,
  saveCachedCatalog,
  saveCachedCoverBlob,
  saveCachedDriveId,
} from './db';
import { getStoredAccessToken, trySilentRefresh } from './googleAuth';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const USER_STATE_FILENAME = 'user_state.json';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';

export class DriveAuthError extends Error {
  constructor(message = 'Sessão do Google expirada. Faça login novamente.') {
    super(message);
    this.name = 'DriveAuthError';
  }
}

export class DriveNotFoundError extends Error {
  constructor(message = 'Arquivo ou pasta não encontrado no Google Drive (404).') {
    super(message);
    this.name = 'DriveNotFoundError';
  }
}

export class DrivePermissionError extends Error {
  constructor(
    message = 'Sem permissão de leitura ou download para este item no Google Drive (403).',
  ) {
    super(message);
    this.name = 'DrivePermissionError';
  }
}

interface DriveFileMeta {
  id: string;
  name: string;
  mimeType?: string;
  modifiedTime?: string;
  size?: string;
  parents?: string[];
  shortcutDetails?: {
    targetId?: string;
    targetMimeType?: string;
  };
}

function resolveEffectiveToken(fallbackToken: string): string {
  return getStoredAccessToken() || fallbackToken;
}

async function driveFetch(
  url: string,
  accessToken: string,
  init: RequestInit = {},
): Promise<Response> {
  const token = resolveEffectiveToken(accessToken);
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);

  let res = await fetch(url, { ...init, headers });

  if (res.status === 401) {
    const refreshed = await trySilentRefresh();
    if (refreshed) {
      const retryHeaders = new Headers(init.headers);
      retryHeaders.set('Authorization', `Bearer ${refreshed}`);
      res = await fetch(url, { ...init, headers: retryHeaders });
    }
  }

  if (res.status === 401) {
    throw new DriveAuthError();
  }
  if (res.status === 404) {
    throw new DriveNotFoundError();
  }
  if (res.status === 403) {
    const body = await res.text().catch(() => '');
    throw new DrivePermissionError(
      `Permissão negada ou download bloqueado no Google Drive (403). ${body ? '' : ''}`.trim(),
    );
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Erro Google Drive (${res.status}): ${body || res.statusText}`);
  }
  return res;
}

function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export async function findRootFolderByName(
  accessToken: string,
  folderName: string,
): Promise<DriveFileMeta | null> {
  const q = `name = '${escapeDriveQuery(folderName)}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
  const params = new URLSearchParams({
    q,
    fields: 'files(id, name, modifiedTime)',
    pageSize: '10',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  const res = await driveFetch(`${DRIVE_API}/files?${params}`, accessToken);
  const data = (await res.json()) as { files?: DriveFileMeta[] };
  return data.files?.[0] ?? null;
}

export async function getFolderMetaById(
  accessToken: string,
  folderId: string,
): Promise<DriveFileMeta> {
  const params = new URLSearchParams({
    fields: 'id, name, mimeType, modifiedTime',
    supportsAllDrives: 'true',
  });
  const res = await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(folderId)}?${params}`,
    accessToken,
  );
  return (await res.json()) as DriveFileMeta;
}

async function findChildByName(
  accessToken: string,
  parentId: string,
  name: string,
): Promise<DriveFileMeta | null> {
  const q = `'${escapeDriveQuery(parentId)}' in parents and name = '${escapeDriveQuery(name)}' and trashed = false`;
  const params = new URLSearchParams({
    q,
    fields: 'files(id, name, mimeType, modifiedTime, size)',
    pageSize: '5',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  const res = await driveFetch(`${DRIVE_API}/files?${params}`, accessToken);
  const data = (await res.json()) as { files?: DriveFileMeta[] };
  return data.files?.[0] ?? null;
}

function normalizeLooseName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[:*?"<>|\\/_–—-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function stripPdfExt(name: string): string {
  return name.trim().replace(/(?:\s*\.pdf)+$/i, '');
}

function isFolderItem(item: DriveFileMeta): boolean {
  if (item.mimeType === FOLDER_MIME) return true;
  if (item.mimeType === SHORTCUT_MIME) {
    return item.shortcutDetails?.targetMimeType === FOLDER_MIME;
  }
  return false;
}

const inflightFolderLists = new Map<string, Promise<DriveFileMeta[]>>();

async function listFolderChildren(
  accessToken: string,
  parentId: string,
): Promise<DriveFileMeta[]> {
  const existing = inflightFolderLists.get(parentId);
  if (existing) return existing;

  const task = (async () => {
    const all: DriveFileMeta[] = [];
    let pageToken: string | undefined;

    do {
      const params = new URLSearchParams({
        q: `'${escapeDriveQuery(parentId)}' in parents and trashed = false`,
        fields:
          'nextPageToken, files(id, name, mimeType, shortcutDetails(targetId, targetMimeType))',
        pageSize: '1000',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      });
      if (pageToken) {
        params.set('pageToken', pageToken);
      }

      const res = await driveFetch(`${DRIVE_API}/files?${params}`, accessToken);
      const data = (await res.json()) as {
        nextPageToken?: string;
        files?: DriveFileMeta[];
      };
      if (data.files?.length) {
        all.push(...data.files);
      }
      pageToken = data.nextPageToken;
    } while (pageToken);

    return all;
  })();

  inflightFolderLists.set(parentId, task);
  try {
    return await task;
  } finally {
    inflightFolderLists.delete(parentId);
  }
}

async function findChildResilient(
  accessToken: string,
  rootFolderId: string,
  parentId: string,
  parentRelPath: string,
  segment: string,
  expectFolder: boolean,
): Promise<{ match: DriveFileMeta | null; listedCount: number }> {
  if (parentRelPath.startsWith('_system')) {
    const item = await findChildByName(accessToken, parentId, segment);
    return { match: item, listedCount: item ? 1 : 0 };
  }

  const children = await listFolderChildren(accessToken, parentId);

  await Promise.all(
    children.map((child) => {
      const childRel = parentRelPath ? `${parentRelPath}/${child.name}` : child.name;
      const targetId = child.shortcutDetails?.targetId || child.id;
      return saveCachedDriveId(rootFolderId, childRel, targetId);
    }),
  );

  const pickByType = (candidates: DriveFileMeta[]): DriveFileMeta | null => {
    if (candidates.length === 0) return null;
    const typed = candidates.find((c) => isFolderItem(c) === expectFolder);
    return typed ?? candidates[0];
  };

  const exact = pickByType(children.filter((c) => c.name === segment));
  if (exact) return { match: exact, listedCount: children.length };

  const nfcTarget = segment.normalize('NFC');
  const nfcMatch = pickByType(
    children.filter((c) => c.name.normalize('NFC') === nfcTarget),
  );
  if (nfcMatch) return { match: nfcMatch, listedCount: children.length };

  const looseTarget = normalizeLooseName(segment);
  const looseMatch = pickByType(
    children.filter((c) => normalizeLooseName(c.name) === looseTarget),
  );
  if (looseMatch) return { match: looseMatch, listedCount: children.length };

  if (!expectFolder) {
    const stemTarget = normalizeLooseName(stripPdfExt(segment));
    const stemMatch = pickByType(
      children.filter(
        (c) => !isFolderItem(c) && normalizeLooseName(stripPdfExt(c.name)) === stemTarget,
      ),
    );
    return { match: stemMatch, listedCount: children.length };
  }

  return { match: null, listedCount: children.length };
}

/**
 * Fallback de busca direta na API do Drive pelo nome do arquivo quando a travessia
 * por pasta falha (ex.: atalhos renomeados ou estrutura divergente).
 */
async function fallbackSearchPdfInDrive(
  accessToken: string,
  relativePath: string,
): Promise<string | null> {
  const segments = relativePath.split('/').filter(Boolean);
  const fileName = segments[segments.length - 1];
  const expectedParent = segments.length >= 2 ? segments[segments.length - 2] : '';
  if (!fileName) return null;

  const stem = stripPdfExt(fileName);
  const searchToken = stem.slice(0, 40).replace(/'/g, '');
  const q = `name contains '${escapeDriveQuery(searchToken)}' and mimeType != '${FOLDER_MIME}' and trashed = false`;
  const params = new URLSearchParams({
    q,
    fields: 'files(id, name, parents, mimeType, shortcutDetails(targetId))',
    pageSize: '25',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });

  const res = await driveFetch(`${DRIVE_API}/files?${params}`, accessToken);
  const data = (await res.json()) as { files?: DriveFileMeta[] };
  const targetStem = normalizeLooseName(stem);
  const candidates = (data.files || []).filter(
    (c) => normalizeLooseName(stripPdfExt(c.name)) === targetStem,
  );

  if (candidates.length === 0) return null;
  if (candidates.length === 1 || !expectedParent) {
    return candidates[0].shortcutDetails?.targetId || candidates[0].id;
  }

  const normalizedExpectedParent = normalizeLooseName(expectedParent);
  for (const candidate of candidates) {
    const parentId = candidate.parents?.[0];
    if (!parentId) continue;
    try {
      const parentMeta = await getFolderMetaById(accessToken, parentId);
      if (normalizeLooseName(parentMeta.name) === normalizedExpectedParent) {
        return candidate.shortcutDetails?.targetId || candidate.id;
      }
    } catch {
      // ignora erro ao inspecionar pai
    }
  }

  return candidates[0].shortcutDetails?.targetId || candidates[0].id;
}

/**
 * Resolve um relativePath (ex: "MARVEL INDIVIDUAL/Cable/2018/Capítulo 03.pdf")
 * para o fileId real no Google Drive, usando cache em IndexedDB isolado por raiz.
 */
export async function resolveRelativePathToDriveId(
  accessToken: string,
  rootFolderId: string,
  relativePath: string,
  knownFileId?: string,
  options: { skipCache?: boolean } = {},
): Promise<string> {
  if (!options.skipCache && knownFileId) {
    return knownFileId;
  }

  if (!options.skipCache) {
    const cached = await getCachedDriveId(rootFolderId, relativePath);
    if (cached) {
      return cached;
    }
  }

  const segments = relativePath.split('/').filter(Boolean);
  let currentParentId = rootFolderId;
  let accumulatedPath = '';

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    const isLast = i === segments.length - 1;
    const parentRelPath = accumulatedPath;
    accumulatedPath = accumulatedPath ? `${accumulatedPath}/${segment}` : segment;

    if (!options.skipCache) {
      const cachedSegmentId = await getCachedDriveId(rootFolderId, accumulatedPath);
      if (cachedSegmentId) {
        currentParentId = cachedSegmentId;
        continue;
      }
    }

    const { match, listedCount } = await findChildResilient(
      accessToken,
      rootFolderId,
      currentParentId,
      parentRelPath,
      segment,
      !isLast,
    );

    if (!match) {
      if (!relativePath.startsWith('_system')) {
        const fallbackId = await fallbackSearchPdfInDrive(accessToken, relativePath);
        if (fallbackId) {
          await saveCachedDriveId(rootFolderId, relativePath, fallbackId);
          return fallbackId;
        }
      }
      throw new DriveNotFoundError(
        `Arquivo ou pasta não encontrado no Drive: "${accumulatedPath}" (${listedCount} itens listados na pasta pai).`,
      );
    }

    const resolvedId = match.shortcutDetails?.targetId || match.id;
    await saveCachedDriveId(rootFolderId, accumulatedPath, resolvedId);
    currentParentId = resolvedId;
  }

  return currentParentId;
}

export async function resolvePdfDriveId(
  accessToken: string,
  rootFolderId: string,
  file: CatalogFile,
  skipCache = false,
): Promise<string> {
  return resolveRelativePathToDriveId(
    accessToken,
    rootFolderId,
    file.relativePath,
    skipCache ? undefined : file.driveFileId,
    { skipCache },
  );
}

/**
 * Baixa `_system/catalog.json` apenas se a versão no Drive for mais recente
 * que a armazenada no IndexedDB.
 */
export async function syncCatalog(
  accessToken: string,
  rootFolderId: string,
  forceRefresh = false,
): Promise<{ catalog: CatalogData; fromCache: boolean }> {
  const cached = await getCachedCatalog();

  const systemFolder = await findChildByName(accessToken, rootFolderId, '_system');
  if (!systemFolder) {
    if (cached && cached.rootFolderId === rootFolderId) {
      return { catalog: cached.data, fromCache: true };
    }
    throw new Error(
      'Pasta "_system" não encontrada dentro da pasta raiz no Google Drive. Execute o indexador e faça o upload de "_system".',
    );
  }
  await saveCachedDriveId(rootFolderId, '_system', systemFolder.id);

  const catalogMeta = await findChildByName(accessToken, systemFolder.id, 'catalog.json');
  if (!catalogMeta) {
    throw new Error('Arquivo "_system/catalog.json" não encontrado no Google Drive.');
  }
  await saveCachedDriveId(rootFolderId, '_system/catalog.json', catalogMeta.id);

  const remoteModified = catalogMeta.modifiedTime || '';
  if (
    !forceRefresh &&
    cached &&
    cached.rootFolderId === rootFolderId &&
    cached.modifiedTime === remoteModified
  ) {
    return { catalog: cached.data, fromCache: true };
  }

  const res = await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(catalogMeta.id)}?alt=media&supportsAllDrives=true`,
    accessToken,
  );
  const catalogData = (await res.json()) as CatalogData;

  await saveCachedCatalog({
    data: catalogData,
    modifiedTime: remoteModified,
    rootFolderId,
  });

  return { catalog: catalogData, fromCache: false };
}

const inflightCovers = new Map<string, Promise<Blob | null>>();

export async function fetchCoverBlob(
  accessToken: string,
  rootFolderId: string,
  coverRelPath: string,
): Promise<Blob | null> {
  const cachedBlob = await getCachedCoverBlob(coverRelPath);
  if (cachedBlob) {
    return cachedBlob;
  }

  const existing = inflightCovers.get(coverRelPath);
  if (existing) {
    return existing;
  }

  const task = (async (): Promise<Blob | null> => {
    try {
      const fullSystemPath = `_system/${coverRelPath}`;
      const fileId = await resolveRelativePathToDriveId(accessToken, rootFolderId, fullSystemPath);
      const res = await driveFetch(
        `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
        accessToken,
      );
      const blob = await res.blob();
      await saveCachedCoverBlob(coverRelPath, blob);
      return blob;
    } catch {
      return null;
    } finally {
      inflightCovers.delete(coverRelPath);
    }
  })();

  inflightCovers.set(coverRelPath, task);
  return task;
}

/**
 * Baixa o PDF em streaming reportando o progresso (0 a 100) para a UI.
 */
export async function fetchPdfBuffer(
  accessToken: string,
  fileId: string,
  expectedSize: number,
  onProgress?: (percent: number, loadedBytes: number, totalBytes: number) => void,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const res = await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
    accessToken,
    { signal },
  );

  const headerLength = Number(res.headers.get('Content-Length') || 0);
  const totalBytes = headerLength > 0 ? headerLength : expectedSize;

  if (!res.body) {
    const buf = await res.arrayBuffer();
    onProgress?.(100, buf.byteLength, buf.byteLength);
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      if (totalBytes > 0) {
        const pct = Math.min(99, Math.round((loaded / totalBytes) * 100));
        onProgress?.(pct, loaded, totalBytes);
      }
    }
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  onProgress?.(100, loaded, loaded);
  return merged.buffer;
}

/**
 * Resolve e baixa o PDF com invalidação automática de cache caso um ID salvo retorne 404.
 */
export async function openAndDownloadPdf(
  accessToken: string,
  rootFolderId: string,
  file: CatalogFile,
  onProgress?: (percent: number, loadedBytes: number, totalBytes: number) => void,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const firstId = await resolvePdfDriveId(accessToken, rootFolderId, file, false);
  try {
    return await fetchPdfBuffer(accessToken, firstId, file.size, onProgress, signal);
  } catch (err) {
    if (err instanceof DriveNotFoundError) {
      await invalidateDrivePathAndAncestors(rootFolderId, file.relativePath);
      const freshId = await resolvePdfDriveId(accessToken, rootFolderId, file, true);
      return await fetchPdfBuffer(accessToken, freshId, file.size, onProgress, signal);
    }
    throw err;
  }
}

/**
 * Lê `user_state.json` do `appDataFolder` oculto do próprio usuário.
 */
export async function loadUserStateFromDrive(accessToken: string): Promise<UserState | null> {
  const params = new URLSearchParams({
    spaces: 'appDataFolder',
    q: `name = '${USER_STATE_FILENAME}' and trashed = false`,
    fields: 'files(id, name, modifiedTime)',
    pageSize: '1',
  });

  const listRes = await driveFetch(`${DRIVE_API}/files?${params}`, accessToken);
  const listData = (await listRes.json()) as { files?: DriveFileMeta[] };
  const file = listData.files?.[0];
  if (!file) {
    return null;
  }

  const contentRes = await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(file.id)}?alt=media`,
    accessToken,
  );
  return (await contentRes.json()) as UserState;
}

/**
 * Salva `user_state.json` no `appDataFolder` oculto do próprio usuário.
 */
export async function saveUserStateToDrive(
  accessToken: string,
  state: UserState,
): Promise<void> {
  const params = new URLSearchParams({
    spaces: 'appDataFolder',
    q: `name = '${USER_STATE_FILENAME}' and trashed = false`,
    fields: 'files(id)',
    pageSize: '1',
  });

  const listRes = await driveFetch(`${DRIVE_API}/files?${params}`, accessToken);
  const listData = (await listRes.json()) as { files?: DriveFileMeta[] };
  const existing = listData.files?.[0];
  const jsonPayload = JSON.stringify(state);

  if (existing) {
    await driveFetch(
      `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(existing.id)}?uploadType=media`,
      accessToken,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: jsonPayload,
      },
    );
    return;
  }

  const boundary = 'comicvault_appdata_boundary';
  const metadata = JSON.stringify({
    name: USER_STATE_FILENAME,
    parents: ['appDataFolder'],
  });
  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${metadata}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json\r\n\r\n` +
    `${jsonPayload}\r\n` +
    `--${boundary}--`;

  await driveFetch(`${DRIVE_UPLOAD_API}/files?uploadType=multipart`, accessToken, {
    method: 'POST',
    headers: {
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body: multipartBody,
  });
}
