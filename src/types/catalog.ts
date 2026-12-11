export interface CatalogFile {
  name: string;
  title: string;
  relativePath: string;
  size: number;
  mtime: number;
  pageCount: number;
  cover: string | null;
  driveFileId?: string;
}

export interface CatalogFolder {
  name: string;
  relativePath: string;
  cover: string | null;
  totalFiles: number;
  folders: CatalogFolder[];
  files: CatalogFile[];
  driveFileId?: string;
}

export interface CatalogData {
  version: number;
  rootName: string;
  generatedAt: string;
  totalFiles: number;
  root: CatalogFolder;
}

export type ReadingMode = 'vertical' | 'paged';

export interface ReadingProgress {
  relativePath: string;
  title: string;
  folderPath: string;
  cover: string | null;
  currentPage: number;
  totalPages: number;
  completed: boolean;
  lastReadAt: string;
  driveFileId?: string;
}

export interface UserPreferences {
  readingMode: ReadingMode;
  rootFolderId?: string;
  rootFolderName?: string;
}

export interface UserState {
  progress: Record<string, ReadingProgress>;
  preferences: UserPreferences;
  updatedAt: string;
}

export interface UserProfile {
  name: string;
  email: string;
  picture?: string;
}
