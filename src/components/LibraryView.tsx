import React, { useMemo } from 'react';
import { ArrowLeft, CheckCircle2, ChevronRight, Folder, Home } from 'lucide-react';
import type { CatalogData, CatalogFile, CatalogFolder, ReadingProgress } from '../types/catalog';
import { getFolderByPath } from '../utils/catalogUtils';
import { CoverImage } from './CoverImage';

interface LibraryViewProps {
  catalog: CatalogData;
  currentPath: string;
  progressMap: Record<string, ReadingProgress>;
  accessToken: string;
  rootFolderId: string;
  onNavigateFolder: (folderPath: string) => void;
  onOpenFile: (file: CatalogFile) => void;
  onBackHome: () => void;
  onGoBack?: () => void;
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  catalog,
  currentPath,
  progressMap,
  accessToken,
  rootFolderId,
  onNavigateFolder,
  onOpenFile,
  onBackHome,
  onGoBack,
}) => {
  const currentFolder = useMemo<CatalogFolder>(() => {
    return getFolderByPath(catalog.root, currentPath) || catalog.root;
  }, [catalog, currentPath]);

  const breadcrumbs = useMemo(() => {
    const parts = currentPath.split('/').filter(Boolean);
    return parts.map((name, idx) => ({
      name,
      path: parts.slice(0, idx + 1).join('/'),
    }));
  }, [currentPath]);

  const handleGoUp = () => {
    if (onGoBack) {
      onGoBack();
      return;
    }
    if (!currentPath) {
      onBackHome();
      return;
    }
    const parts = currentPath.split('/').filter(Boolean);
    parts.pop();
    onNavigateFolder(parts.join('/'));
  };

  return (
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
      {/* Barra de Breadcrumbs */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleGoUp}
          className="mr-1 inline-flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-300 transition hover:bg-zinc-800 hover:text-white"
          title="Voltar"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>

        <nav className="flex flex-wrap items-center gap-1 text-sm" aria-label="Breadcrumb">
          <button
            type="button"
            onClick={() => onNavigateFolder('')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 transition ${
              !currentPath
                ? 'bg-zinc-800 font-semibold text-white'
                : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
            }`}
          >
            <Home className="h-3.5 w-3.5" />
            <span>Biblioteca</span>
          </button>

          {breadcrumbs.map((crumb, index) => {
            const isLast = index === breadcrumbs.length - 1;
            return (
              <React.Fragment key={crumb.path}>
                <ChevronRight className="h-4 w-4 text-zinc-600" />
                <button
                  type="button"
                  onClick={() => onNavigateFolder(crumb.path)}
                  className={`rounded-lg px-2.5 py-1 text-left transition ${
                    isLast
                      ? 'bg-zinc-800 font-semibold text-white'
                      : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
                  }`}
                >
                  {crumb.name}
                </button>
              </React.Fragment>
            );
          })}
        </nav>
      </div>

      {/* Cabeçalho da pasta atual */}
      <div className="flex items-baseline justify-between border-b border-zinc-800/80 pb-3">
        <h1 className="text-xl font-bold text-white sm:text-2xl">
          {currentPath ? currentFolder.name : 'Biblioteca Completa'}
        </h1>
        <span className="text-xs text-zinc-400">
          {currentFolder.folders.length > 0 && `${currentFolder.folders.length} pastas`}
          {currentFolder.folders.length > 0 && currentFolder.files.length > 0 && ' · '}
          {currentFolder.files.length > 0 && `${currentFolder.files.length} capítulos`}
        </span>
      </div>

      {/* Grade Responsiva Estilo Estante */}
      {currentFolder.folders.length === 0 && currentFolder.files.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-800 py-16 text-center text-sm text-zinc-500">
          Esta pasta está vazia.
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {/* Pastas / Coleções */}
          {currentFolder.folders.map((folder) => (
            <button
              key={folder.relativePath}
              type="button"
              onClick={() => onNavigateFolder(folder.relativePath)}
              className="group flex flex-col text-left focus:outline-none"
            >
              <div className="relative aspect-[2/3] w-full overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 shadow-lg transition duration-200 group-hover:-translate-y-1 group-hover:border-amber-500/60 group-hover:shadow-amber-500/10">
                <CoverImage
                  coverPath={folder.cover}
                  alt={folder.name}
                  accessToken={accessToken}
                  rootFolderId={rootFolderId}
                  className="h-full w-full"
                />

                {/* Badge discreto de Pasta */}
                <div className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-md bg-zinc-950/85 px-2 py-1 text-[11px] font-medium text-amber-300 backdrop-blur">
                  <Folder className="h-3 w-3 fill-amber-400/20" />
                  <span>{folder.totalFiles}</span>
                </div>

                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-zinc-950/90 to-transparent" />
              </div>

              <span className="mt-2 line-clamp-2 text-xs font-semibold text-zinc-200 group-hover:text-white sm:text-sm">
                {folder.name}
              </span>
            </button>
          ))}

          {/* Arquivos PDF / Capítulos */}
          {currentFolder.files.map((file) => {
            const prog = progressMap[file.relativePath];
            const isCompleted = prog?.completed;
            const isReading = prog && !prog.completed && prog.currentPage > 0;
            const total = prog?.totalPages || file.pageCount || 0;
            const pct =
              isReading && total > 0
                ? Math.min(100, Math.round((prog.currentPage / total) * 100))
                : 0;

            return (
              <button
                key={file.relativePath}
                type="button"
                onClick={() => onOpenFile(file)}
                className="group flex flex-col text-left focus:outline-none"
              >
                <div className="relative aspect-[2/3] w-full overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 shadow-lg transition duration-200 group-hover:-translate-y-1 group-hover:border-red-500/70 group-hover:shadow-red-500/10">
                  <CoverImage
                    coverPath={file.cover}
                    alt={file.title}
                    accessToken={accessToken}
                    rootFolderId={rootFolderId}
                    className="h-full w-full"
                  />

                  {/* Badge de Status de Leitura */}
                  {isCompleted ? (
                    <div className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-emerald-600/90 px-2 py-0.5 text-[10px] font-semibold text-white shadow backdrop-blur">
                      <CheckCircle2 className="h-3 w-3" />
                      <span>Concluído</span>
                    </div>
                  ) : isReading ? (
                    <div className="absolute right-2 top-2 rounded-md bg-red-600/90 px-2 py-0.5 text-[10px] font-semibold text-white shadow backdrop-blur">
                      Pág. {prog.currentPage}/{total || '?'}
                    </div>
                  ) : (
                    <div className="absolute right-2 top-2 rounded-md bg-zinc-950/80 px-2 py-0.5 text-[10px] font-medium text-zinc-300 backdrop-blur">
                      Não lido
                    </div>
                  )}

                  {/* Barra de progresso na base da capa */}
                  {isReading && pct > 0 && (
                    <div className="absolute inset-x-0 bottom-0 h-1 bg-zinc-800/90">
                      <div
                        className="h-full bg-red-500"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}
                </div>

                <span className="mt-2 line-clamp-2 text-xs font-medium text-zinc-200 group-hover:text-white sm:text-sm">
                  {file.title}
                </span>
                {file.pageCount > 0 && (
                  <span className="mt-0.5 text-[11px] text-zinc-500">
                    {file.pageCount} páginas
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </main>
  );
};
