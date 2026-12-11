import type { CatalogData, CatalogFile, CatalogFolder } from '../types/catalog';

export function getFolderByPath(root: CatalogFolder, relPath: string): CatalogFolder | null {
  if (!relPath) return root;
  const parts = relPath.split('/').filter(Boolean);
  let current: CatalogFolder = root;
  for (const part of parts) {
    const next = current.folders.find((f) => f.name === part);
    if (!next) return null;
    current = next;
  }
  return current;
}

export function getParentFolderPath(relativePath: string): string {
  const parts = relativePath.split('/').filter(Boolean);
  parts.pop();
  return parts.join('/');
}

export function formatReadablePath(relativePath: string): string {
  return relativePath
    .replace(/\.pdf$/i, '')
    .split('/')
    .filter(Boolean)
    .join(' / ');
}

export function getPreviousChapter(
  catalog: CatalogData,
  currentFile: CatalogFile,
): CatalogFile | null {
  const parentPath = getParentFolderPath(currentFile.relativePath);
  const parentFolder = getFolderByPath(catalog.root, parentPath);
  if (!parentFolder) return null;
  const idx = parentFolder.files.findIndex((f) => f.relativePath === currentFile.relativePath);
  if (idx <= 0) {
    return null;
  }
  return parentFolder.files[idx - 1];
}

export function getNextChapter(
  catalog: CatalogData,
  currentFile: CatalogFile,
): CatalogFile | null {
  const parentPath = getParentFolderPath(currentFile.relativePath);
  const parentFolder = getFolderByPath(catalog.root, parentPath);
  if (!parentFolder) return null;
  const idx = parentFolder.files.findIndex((f) => f.relativePath === currentFile.relativePath);
  if (idx === -1 || idx + 1 >= parentFolder.files.length) {
    return null;
  }
  return parentFolder.files[idx + 1];
}

export interface GlobalSearchResults {
  folders: CatalogFolder[];
  files: CatalogFile[];
}

export interface SearchIndex {
  folders: Array<{ item: CatalogFolder; searchText: string }>;
  files: Array<{ item: CatalogFile; searchText: string }>;
}

function normalizeSearchText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function buildSearchIndex(root: CatalogFolder): SearchIndex {
  const folders: SearchIndex['folders'] = [];
  const files: SearchIndex['files'] = [];

  function walk(node: CatalogFolder) {
    if (node.relativePath) {
      folders.push({
        item: node,
        searchText: normalizeSearchText(node.relativePath),
      });
    }
    for (const file of node.files) {
      files.push({
        item: file,
        searchText: normalizeSearchText(file.relativePath),
      });
    }
    for (const sub of node.folders) {
      walk(sub);
    }
  }

  walk(root);
  return { folders, files };
}

export function querySearchIndex(
  index: SearchIndex,
  query: string,
  maxPerGroup = 25,
): GlobalSearchResults {
  const normalized = normalizeSearchText(query).trim();
  if (!normalized) {
    return { folders: [], files: [] };
  }

  const terms = normalized.split(/\s+/).filter(Boolean);
  const folders: CatalogFolder[] = [];
  const files: CatalogFile[] = [];

  for (const entry of index.folders) {
    if (terms.every((t) => entry.searchText.includes(t))) {
      folders.push(entry.item);
      if (folders.length >= maxPerGroup) break;
    }
  }

  for (const entry of index.files) {
    if (terms.every((t) => entry.searchText.includes(t))) {
      files.push(entry.item);
      if (files.length >= maxPerGroup) break;
    }
  }

  return { folders, files };
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / 1024 ** exp;
  return `${val.toFixed(exp === 0 ? 0 : 1)} ${units[exp]}`;
}
