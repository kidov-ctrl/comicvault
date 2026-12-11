import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookMarked,
  FileText,
  Folder,
  FolderCog,
  LogOut,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { CatalogData, CatalogFile, CatalogFolder, UserProfile } from '../types/catalog';
import { buildSearchIndex, formatReadablePath, querySearchIndex } from '../utils/catalogUtils';
import { CoverImage } from './CoverImage';

interface HeaderProps {
  profile: UserProfile;
  catalog: CatalogData | null;
  accessToken: string;
  rootFolderId: string;
  syncing: boolean;
  onNavigateHome: () => void;
  onOpenFolder: (folderPath: string) => void;
  onOpenFile: (file: CatalogFile) => void;
  onSyncCatalog: () => void;
  onChangeRootFolder: () => void;
  onClearCache: () => void;
  onLogout: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  profile,
  catalog,
  accessToken,
  rootFolderId,
  syncing,
  onNavigateHome,
  onOpenFolder,
  onOpenFile,
  onSyncCatalog,
  onChangeRootFolder,
  onClearCache,
  onLogout,
}) => {
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [searchOpen, setSearchOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const searchIndex = useMemo(() => {
    return catalog ? buildSearchIndex(catalog.root) : null;
  }, [catalog]);

  const results = useMemo(() => {
    if (!searchIndex || !deferredQuery.trim()) {
      return { folders: [] as CatalogFolder[], files: [] as CatalogFile[] };
    }
    return querySearchIndex(searchIndex, deferredQuery, 20);
  }, [searchIndex, deferredQuery]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
        setSearchOpen(true);
      } else if (e.key === 'Escape') {
        setSearchOpen(false);
        setMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const hasResults = results.folders.length > 0 || results.files.length > 0;

  return (
    <header className="sticky top-0 z-40 border-b border-zinc-800/80 bg-zinc-950/90 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-3 px-4 sm:px-6">
        <button
          type="button"
          onClick={onNavigateHome}
          className="flex shrink-0 items-center gap-2.5 text-left transition hover:opacity-90"
        >
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-red-600 shadow shadow-red-600/30">
            <BookMarked className="h-5 w-5 text-white" />
          </div>
          <span className="hidden text-lg font-bold tracking-tight text-white sm:inline">
            ComicVault
          </span>
        </button>

        {/* Busca Global Instantânea */}
        <div ref={searchBoxRef} className="relative flex-1 max-w-2xl">
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-3.5 h-4 w-4 text-zinc-400" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onFocus={() => setSearchOpen(true)}
              onChange={(e) => {
                setQuery(e.target.value);
                setSearchOpen(true);
              }}
              placeholder="Buscar série, personagem, ano ou capítulo (Ctrl+K)..."
              className="w-full rounded-xl border border-zinc-800 bg-zinc-900/90 py-2 pl-10 pr-9 text-sm text-zinc-100 placeholder-zinc-500 transition focus:border-red-500/70 focus:bg-zinc-900 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2.5 rounded-md p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                aria-label="Limpar busca"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {searchOpen && query.trim().length > 0 && (
            <div className="absolute left-0 right-0 top-full z-50 mt-2 max-h-[75vh] overflow-y-auto rounded-2xl border border-zinc-800 bg-zinc-900 shadow-2xl">
              {!hasResults ? (
                <div className="p-6 text-center text-sm text-zinc-400">
                  Nenhum resultado encontrado para &ldquo;{query}&rdquo;.
                </div>
              ) : (
                <div className="divide-y divide-zinc-800/80">
                  {results.folders.length > 0 && (
                    <div className="p-2">
                      <div className="px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                        Pastas / Séries ({results.folders.length})
                      </div>
                      {results.folders.map((folder) => (
                        <button
                          key={folder.relativePath}
                          type="button"
                          onClick={() => {
                            setSearchOpen(false);
                            setQuery('');
                            onOpenFolder(folder.relativePath);
                          }}
                          className="group flex w-full items-center gap-3 rounded-xl p-2 text-left transition hover:bg-zinc-800/80"
                        >
                          <CoverImage
                            coverPath={folder.cover}
                            alt={folder.name}
                            accessToken={accessToken}
                            rootFolderId={rootFolderId}
                            className="h-12 w-8 shrink-0 rounded-md"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 text-sm font-medium text-zinc-100">
                              <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                              <span className="truncate">{folder.name}</span>
                            </div>
                            <p className="truncate text-xs text-zinc-400">
                              {formatReadablePath(folder.relativePath)} · {folder.totalFiles} edições
                            </p>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}

                  {results.files.length > 0 && (
                    <div className="p-2">
                      <div className="px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                        Capítulos ({results.files.length})
                      </div>
                      {results.files.map((file) => (
                        <button
                          key={file.relativePath}
                          type="button"
                          onClick={() => {
                            setSearchOpen(false);
                            setQuery('');
                            onOpenFile(file);
                          }}
                          className="group flex w-full items-center gap-3 rounded-xl p-2 text-left transition hover:bg-zinc-800/80"
                        >
                          <CoverImage
                            coverPath={file.cover}
                            alt={file.title}
                            accessToken={accessToken}
                            rootFolderId={rootFolderId}
                            className="h-12 w-8 shrink-0 rounded-md"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 text-sm font-medium text-zinc-100">
                              <FileText className="h-3.5 w-3.5 shrink-0 text-red-400" />
                              <span className="truncate">{file.title}</span>
                            </div>
                            <p className="truncate text-xs text-zinc-400">
                              {formatReadablePath(file.relativePath)}
                              {file.pageCount > 0 ? ` · ${file.pageCount} págs.` : ''}
                            </p>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Ações e Perfil */}
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={onSyncCatalog}
            disabled={syncing}
            title="Verificar atualizações do catálogo"
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 text-zinc-300 transition hover:bg-zinc-800 hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} />
          </button>

          <div ref={menuRef} className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              className="flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 p-1 pr-2.5 transition hover:bg-zinc-800"
            >
              {profile.picture ? (
                <img
                  src={profile.picture}
                  alt={profile.name}
                  className="h-7 w-7 rounded-lg object-cover"
                />
              ) : (
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-red-600 text-xs font-bold text-white">
                  {profile.name.charAt(0).toUpperCase()}
                </div>
              )}
              <span className="hidden max-w-[110px] truncate text-xs font-medium text-zinc-200 md:inline">
                {profile.name.split(' ')[0]}
              </span>
            </button>

            {menuOpen && (
              <div className="absolute right-0 top-full z-50 mt-2 w-64 rounded-2xl border border-zinc-800 bg-zinc-900 p-2 shadow-2xl">
                <div className="border-b border-zinc-800 px-3 py-2.5">
                  <p className="truncate text-sm font-semibold text-white">{profile.name}</p>
                  <p className="truncate text-xs text-zinc-400">{profile.email}</p>
                </div>

                <div className="mt-1 space-y-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onChangeRootFolder();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs text-zinc-300 transition hover:bg-zinc-800 hover:text-white"
                  >
                    <FolderCog className="h-4 w-4 text-zinc-400" />
                    Alterar pasta raiz do Drive
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onClearCache();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs text-zinc-300 transition hover:bg-zinc-800 hover:text-white"
                  >
                    <Trash2 className="h-4 w-4 text-zinc-400" />
                    Limpar cache local (capas/catálogo)
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onLogout();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs text-red-400 transition hover:bg-red-950/40 hover:text-red-300"
                  >
                    <LogOut className="h-4 w-4" />
                    Sair da conta
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};
