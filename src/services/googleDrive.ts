import type { CatalogData, CatalogFile, UserState } from '../types/catalog';
import {
  getCachedCatalog,
  getCachedCoverBlob,
  getCachedDriveId,
  saveCachedCatalog,
  saveCachedCoverBlob,
  saveCachedDriveId,
} from './db';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const USER_STATE_FILENAME = 'user_state.json';

export class DriveAuthError extends Error {
  constructor(message = 'Sessão do Google expirada. Faça login novamente.') {
    super(message);
    this.name = 'DriveAuthError';
  }
}

interface DriveFileMeta {
  id: string;
  name: string;
  mimeType?: string;
  modifiedTime?: string;
  size?: string;
  shortcutDetails?: {
    targetId?: string;
  };
}

async function driveFetch(
  url: string,
  accessToken: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    throw new DriveAuthError();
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
  const q = `name = '${escapeDriveQuery(folderName)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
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
  const res = await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(folderId)}?${params}`, accessToken);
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
  // Google Drive Desktop no Windows substitui caracteres inválidos (: ? * " < > |) por espaço
  return name
    .normalize('NFC')
    .replace(/[:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase();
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
        fields: 'nextPageToken, files(id, name, mimeType, shortcutDetails(targetId))',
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
  parentId: string,
  parentRelPath: string,
  segment: string,
): Promise<DriveFileMeta | null> {
  // Para _system/covers (milhares de hashes ASCII), consulta direta por nome é mais rápida
  if (parentRelPath.startsWith('_system')) {
    return findChildByName(accessToken, parentId, segment);
  }

  const children = await listFolderChildren(accessToken, parentId);

  // Aproveita a listagem única para colocar todos os irmãos em cache no IndexedDB
  await Promise.all(
    children.map((child) => {
      const childRel = parentRelPath ? `${parentRelPath}/${child.name}` : child.name;
      const targetId = child.shortcutDetails?.targetId || child.id;
      return saveCachedDriveId(childRel, targetId);
    }),
  );

  const exact = children.find((c) => c.name === segment);
  if (exact) return exact;

  const nfcTarget = segment.normalize('NFC');
  const nfcMatch = children.find((c) => c.name.normalize('NFC') === nfcTarget);
  if (nfcMatch) return nfcMatch;

  const looseTarget = normalizeLooseName(segment);
  return children.find((c) => normalizeLooseName(c.name) === looseTarget) ?? null;
}

/**
 * Resolve um relativePath (ex: "MARVEL INDIVIDUAL/Cable/2018/Capítulo 03.pdf")
 * para o fileId real no Google Drive, usando cache em IndexedDB por segmento.
 */
export async function resolveRelativePathToDriveId(
  accessToken: string,
  rootFolderId: string,
  relativePath: string,
  knownFileId?: string,
): Promise<string> {
  if (knownFileId) {
    return knownFileId;
  }

  const cached = await getCachedDriveId(relativePath);
  if (cached) {
    return cached;
  }

  const segments = relativePath.split('/').filter(Boolean);
  let currentParentId = rootFolderId;
  let accumulatedPath = '';

  for (const segment of segments) {
    const parentRelPath = accumulatedPath;
    accumulatedPath = accumulatedPath ? `${accumulatedPath}/${segment}` : segment;

    const cachedSegmentId = await getCachedDriveId(accumulatedPath);
    if (cachedSegmentId) {
      currentParentId = cachedSegmentId;
      continue;
    }

    const child = await findChildResilient(
      accessToken,
      currentParentId,
      parentRelPath,
      segment,
    );
    if (!child) {
      throw new Error(`Arquivo ou pasta não encontrado no Drive: ${accumulatedPath}`);
    }
    const resolvedId = child.shortcutDetails?.targetId || child.id;
    await saveCachedDriveId(accumulatedPath, resolvedId);
    currentParentId = resolvedId;
  }

  return currentParentId;
}

export async function resolvePdfDriveId(
  accessToken: string,
  rootFolderId: string,
  file: CatalogFile,
): Promise<string> {
  return resolveRelativePathToDriveId(accessToken, rootFolderId, file.relativePath, file.driveFileId);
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
  await saveCachedDriveId('_system', systemFolder.id);

  const catalogMeta = await findChildByName(accessToken, systemFolder.id, 'catalog.json');
  if (!catalogMeta) {
    throw new Error('Arquivo "_system/catalog.json" não encontrado no Google Drive.');
  }
  await saveCachedDriveId('_system/catalog.json', catalogMeta.id);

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

// Fila e deduplicação em memória para evitar requisições duplicadas de capas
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
