import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  clearAllLocalCache,
  getCachedCatalog,
  getLocalUserState,
  saveLocalUserState,
} from './services/db';
import {
  getStoredAccessToken,
  getStoredProfile,
  signInWithGoogle,
  signOutGoogle,
} from './services/googleAuth';
import {
  DriveAuthError,
  findRootFolderByName,
  getFolderMetaById,
  loadUserStateFromDrive,
  saveUserStateToDrive,
  syncCatalog,
} from './services/googleDrive';
import type {
  CatalogData,
  CatalogFile,
  ReadingMode,
  ReadingProgress,
  UserProfile,
  UserState,
} from './types/catalog';
import { getNextChapter, getParentFolderPath, getPreviousChapter } from './utils/catalogUtils';
import { FolderSetupModal } from './components/FolderSetupModal';
import { Header } from './components/Header';
import { HomeView } from './components/HomeView';
import { LibraryView } from './components/LibraryView';
import { LoginScreen } from './components/LoginScreen';
import { PdfReader } from './components/PdfReader';

const DEFAULT_FOLDER_NAME =
  (import.meta.env.VITE_DEFAULT_ROOT_FOLDER_NAME as string | undefined) || 'MARVEL_COPIA';

const EMPTY_USER_STATE: UserState = {
  progress: {},
  preferences: { readingMode: 'vertical' },
  updatedAt: new Date(0).toISOString(),
};

function mergeUserStates(local?: UserState, remote?: UserState | null): UserState {
  if (!local && !remote) return EMPTY_USER_STATE;
  if (!local) return remote!;
  if (!remote) return local;

  const mergedProgress: Record<string, ReadingProgress> = { ...remote.progress };
  for (const [key, localProg] of Object.entries(local.progress)) {
    const remoteProg = mergedProgress[key];
    if (
      !remoteProg ||
      new Date(localProg.lastReadAt).getTime() >= new Date(remoteProg.lastReadAt).getTime()
    ) {
      mergedProgress[key] = localProg;
    }
  }

  const useLocalPrefs =
    new Date(local.updatedAt).getTime() >= new Date(remote.updatedAt).getTime();

  return {
    progress: mergedProgress,
    preferences: useLocalPrefs ? local.preferences : remote.preferences,
    updatedAt: new Date().toISOString(),
  };
}

export function App() {
  const [accessToken, setAccessToken] = useState<string | null>(() => getStoredAccessToken());
  const [profile, setProfile] = useState<UserProfile | null>(() => getStoredProfile());
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [catalog, setCatalog] = useState<CatalogData | null>(null);
  const [rootFolderId, setRootFolderId] = useState<string>('');
  const [userState, setUserState] = useState<UserState>(EMPTY_USER_STATE);

  const [initializing, setInitializing] = useState(false);
  const [syncingCatalog, setSyncingCatalog] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [folderModalOpen, setFolderModalOpen] = useState(false);

  const [view, setView] = useState<'home' | 'library'>('home');
  const [libraryPath, setLibraryPath] = useState<string>('');
  const [activeFile, setActiveFile] = useState<{ file: CatalogFile; initialPage: number } | null>(
    null,
  );

  const syncTimerRef = useRef<number | null>(null);
  const latestStateRef = useRef<UserState>(userState);
  latestStateRef.current = userState;

  const handleAuthExpired = useCallback(() => {
    signOutGoogle();
    setAccessToken(null);
    setProfile(null);
    setAuthError('Sua sessão do Google expirou. Entre novamente para continuar.');
  }, []);

  const scheduleRemoteStateSync = useCallback(
    (stateToSave: UserState, token: string) => {
      if (syncTimerRef.current) {
        window.clearTimeout(syncTimerRef.current);
      }
      syncTimerRef.current = window.setTimeout(() => {
        saveUserStateToDrive(token, stateToSave).catch((err) => {
          if (err instanceof DriveAuthError) {
            handleAuthExpired();
          }
        });
      }, 3500);
    },
    [handleAuthExpired],
  );

  const bootstrapSession = useCallback(
    async (token: string) => {
      setInitializing(true);
      setInitError(null);
      try {
        const [localState, remoteState, cachedCat] = await Promise.all([
          getLocalUserState(),
          loadUserStateFromDrive(token).catch(() => null),
          getCachedCatalog(),
        ]);

        const merged = mergeUserStates(localState, remoteState);
        setUserState(merged);
        await saveLocalUserState(merged);

        let folderId =
          merged.preferences.rootFolderId || cachedCat?.rootFolderId || '';

        if (!folderId) {
          const found = await findRootFolderByName(token, DEFAULT_FOLDER_NAME);
          if (!found) {
            setFolderModalOpen(true);
            setInitializing(false);
            return;
          }
          folderId = found.id;
          const updatedState: UserState = {
            ...merged,
            preferences: {
              ...merged.preferences,
              rootFolderId: folderId,
              rootFolderName: found.name,
            },
            updatedAt: new Date().toISOString(),
          };
          setUserState(updatedState);
          await saveLocalUserState(updatedState);
          scheduleRemoteStateSync(updatedState, token);
        }

        setRootFolderId(folderId);
        const { catalog: loadedCatalog } = await syncCatalog(token, folderId);
        setCatalog(loadedCatalog);
      } catch (err) {
        if (err instanceof DriveAuthError) {
          handleAuthExpired();
          return;
        }
        setInitError(err instanceof Error ? err.message : 'Erro ao inicializar acervo.');
      } finally {
        setInitializing(false);
      }
    },
    [handleAuthExpired, scheduleRemoteStateSync],
  );

  useEffect(() => {
    if (accessToken) {
      bootstrapSession(accessToken);
    }
  }, [accessToken, bootstrapSession]);

  const handleLogin = async () => {
    setAuthLoading(true);
    setAuthError(null);
    try {
      const { accessToken: token, profile: userProf } = await signInWithGoogle();
      setProfile(userProf);
      setAccessToken(token);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Falha ao entrar com Google.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLogout = () => {
    if (syncTimerRef.current) {
      window.clearTimeout(syncTimerRef.current);
    }
    signOutGoogle();
    setAccessToken(null);
    setProfile(null);
    setCatalog(null);
    setActiveFile(null);
  };

  const handleConfirmRootFolder = async (nameOrId: string, isDirectId: boolean) => {
    if (!accessToken) return;
    const meta = isDirectId
      ? await getFolderMetaById(accessToken, nameOrId)
      : await findRootFolderByName(accessToken, nameOrId);

    if (!meta) {
      throw new Error(`Pasta "${nameOrId}" não encontrada no seu Google Drive.`);
    }

    if (meta.id !== rootFolderId) {
      await clearAllLocalCache();
    }

    const { catalog: synced } = await syncCatalog(accessToken, meta.id, true);
    const updatedState: UserState = {
      ...latestStateRef.current,
      preferences: {
        ...latestStateRef.current.preferences,
        rootFolderId: meta.id,
        rootFolderName: meta.name,
      },
      updatedAt: new Date().toISOString(),
    };

    setRootFolderId(meta.id);
    setCatalog(synced);
    setUserState(updatedState);
    setFolderModalOpen(false);
    setInitError(null);
    await saveLocalUserState(updatedState);
    scheduleRemoteStateSync(updatedState, accessToken);
  };

  const handleSyncCatalog = async () => {
    if (!accessToken || !rootFolderId) return;
    setSyncingCatalog(true);
    try {
      const { catalog: updated } = await syncCatalog(accessToken, rootFolderId, true);
      setCatalog(updated);
    } catch (err) {
      if (err instanceof DriveAuthError) {
        handleAuthExpired();
      }
    } finally {
      setSyncingCatalog(false);
    }
  };

  const handleClearCache = async () => {
    await clearAllLocalCache();
    if (accessToken && rootFolderId) {
      await handleSyncCatalog();
    }
  };

  const handleOpenFile = useCallback(
    (file: CatalogFile, overridePage?: number) => {
      const saved = latestStateRef.current.progress[file.relativePath];
      const startPage =
        overridePage ?? (saved && !saved.completed ? Math.max(1, saved.currentPage) : 1);
      setActiveFile({ file, initialPage: startPage });
    },
    [],
  );

  const handleResumeProgress = useCallback(
    (prog: ReadingProgress) => {
      const file: CatalogFile = {
        name: `${prog.title}.pdf`,
        title: prog.title,
        relativePath: prog.relativePath,
        size: 0,
        mtime: 0,
        pageCount: prog.totalPages,
        cover: prog.cover,
        driveFileId: prog.driveFileId,
      };
      setActiveFile({ file, initialPage: Math.max(1, prog.currentPage) });
    },
    [],
  );

  const handleProgressUpdate = useCallback(
    (file: CatalogFile, currentPage: number, totalPages: number) => {
      if (!accessToken) return;
      const completed = totalPages > 0 && currentPage / totalPages >= 0.95;
      const nextProgress: ReadingProgress = {
        relativePath: file.relativePath,
        title: file.title,
        folderPath: getParentFolderPath(file.relativePath),
        cover: file.cover,
        currentPage,
        totalPages,
        completed,
        lastReadAt: new Date().toISOString(),
        driveFileId: file.driveFileId,
      };

      const nextState: UserState = {
        ...latestStateRef.current,
        progress: {
          ...latestStateRef.current.progress,
          [file.relativePath]: nextProgress,
        },
        updatedAt: new Date().toISOString(),
      };

      setUserState(nextState);
      saveLocalUserState(nextState).catch(() => {});
      scheduleRemoteStateSync(nextState, accessToken);
    },
    [accessToken, scheduleRemoteStateSync],
  );

  const handleChangeReadingMode = useCallback(
    (mode: ReadingMode) => {
      if (!accessToken) return;
      const nextState: UserState = {
        ...latestStateRef.current,
        preferences: {
          ...latestStateRef.current.preferences,
          readingMode: mode,
        },
        updatedAt: new Date().toISOString(),
      };
      setUserState(nextState);
      saveLocalUserState(nextState).catch(() => {});
      scheduleRemoteStateSync(nextState, accessToken);
    },
    [accessToken, scheduleRemoteStateSync],
  );

  const previousChapter = useMemo(() => {
    if (!catalog || !activeFile) return null;
    return getPreviousChapter(catalog, activeFile.file);
  }, [catalog, activeFile]);

  const nextChapter = useMemo(() => {
    if (!catalog || !activeFile) return null;
    return getNextChapter(catalog, activeFile.file);
  }, [catalog, activeFile]);

  if (!accessToken || !profile) {
    return (
      <LoginScreen onLogin={handleLogin} loading={authLoading} error={authError} />
    );
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <Header
        profile={profile}
        catalog={catalog}
        accessToken={accessToken}
        rootFolderId={rootFolderId}
        syncing={syncingCatalog}
        onNavigateHome={() => setView('home')}
        onOpenFolder={(folderPath) => {
          setLibraryPath(folderPath);
          setView('library');
        }}
        onOpenFile={(file) => handleOpenFile(file)}
        onSyncCatalog={handleSyncCatalog}
        onChangeRootFolder={() => setFolderModalOpen(true)}
        onClearCache={handleClearCache}
        onLogout={handleLogout}
      />

      {initializing ? (
        <div className="flex min-h-[70vh] flex-col items-center justify-center gap-3 px-4 text-center">
          <Loader2 className="h-9 w-9 animate-spin text-red-500" />
          <p className="text-sm text-zinc-400">
            Sincronizando catálogo e progresso do Google Drive...
          </p>
        </div>
      ) : initError ? (
        <div className="mx-auto mt-12 max-w-lg rounded-2xl border border-red-500/30 bg-red-950/20 p-6 text-center">
          <p className="text-sm text-red-200">{initError}</p>
          <div className="mt-4 flex justify-center gap-3">
            <button
              type="button"
              onClick={() => bootstrapSession(accessToken)}
              className="rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-500"
            >
              Tentar novamente
            </button>
            <button
              type="button"
              onClick={() => setFolderModalOpen(true)}
              className="rounded-xl bg-zinc-800 px-4 py-2 text-xs font-semibold text-zinc-200 hover:bg-zinc-700"
            >
              Selecionar pasta manualmente
            </button>
          </div>
        </div>
      ) : catalog ? (
        view === 'home' ? (
          <HomeView
            catalog={catalog}
            progressMap={userState.progress}
            accessToken={accessToken}
            rootFolderId={rootFolderId}
            onOpenLibrary={() => {
              setLibraryPath('');
              setView('library');
            }}
            onResumeReading={handleResumeProgress}
          />
        ) : (
          <LibraryView
            catalog={catalog}
            currentPath={libraryPath}
            progressMap={userState.progress}
            accessToken={accessToken}
            rootFolderId={rootFolderId}
            onNavigateFolder={(path) => setLibraryPath(path)}
            onOpenFile={(file) => handleOpenFile(file)}
            onBackHome={() => setView('home')}
          />
        )
      ) : null}

      {activeFile && (
        <PdfReader
          file={activeFile.file}
          initialPage={activeFile.initialPage}
          readingMode={userState.preferences.readingMode}
          previousChapter={previousChapter}
          nextChapter={nextChapter}
          accessToken={accessToken}
          rootFolderId={rootFolderId}
          onChangeReadingMode={handleChangeReadingMode}
          onProgressUpdate={handleProgressUpdate}
          onOpenChapter={(targetFile) => handleOpenFile(targetFile, 1)}
          onClose={() => setActiveFile(null)}
        />
      )}

      {folderModalOpen && (
        <FolderSetupModal
          defaultName={DEFAULT_FOLDER_NAME}
          initialFolderId={rootFolderId}
          canClose={Boolean(catalog)}
          onConfirm={handleConfirmRootFolder}
          onClose={() => setFolderModalOpen(false)}
        />
      )}
    </div>
  );
}

export default App;
