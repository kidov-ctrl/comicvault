import React, { useMemo } from 'react';
import { ArrowRight, BookOpen, CheckCircle2, Clock, Library } from 'lucide-react';
import type { CatalogData, ReadingProgress } from '../types/catalog';
import { formatReadablePath } from '../utils/catalogUtils';
import { CoverImage } from './CoverImage';

interface HomeViewProps {
  catalog: CatalogData;
  progressMap: Record<string, ReadingProgress>;
  accessToken: string;
  rootFolderId: string;
  onOpenLibrary: () => void;
  onResumeReading: (progress: ReadingProgress) => void;
}

export const HomeView: React.FC<HomeViewProps> = ({
  catalog,
  progressMap,
  accessToken,
  rootFolderId,
  onOpenLibrary,
  onResumeReading,
}) => {
  const { inProgress, completedCount } = useMemo(() => {
    const all = Object.values(progressMap);
    const active = all
      .filter((p) => !p.completed && p.currentPage >= 1)
      .sort((a, b) => new Date(b.lastReadAt).getTime() - new Date(a.lastReadAt).getTime());
    const completed = all.filter((p) => p.completed).length;
    return { inProgress: active, completedCount: completed };
  }, [progressMap]);

  return (
    <main className="mx-auto max-w-7xl space-y-10 px-4 py-8 sm:px-6">
      {/* Hero / CTA Principal */}
      <section className="relative overflow-hidden rounded-3xl border border-zinc-800 bg-gradient-to-br from-zinc-900 via-zinc-900 to-red-950/30 p-6 sm:p-10">
        <div className="relative z-10 flex flex-col justify-between gap-6 md:flex-row md:items-center">
          <div className="max-w-xl space-y-3">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-red-500/30 bg-red-500/10 px-3 py-1 text-xs font-medium text-red-300">
              <Library className="h-3.5 w-3.5" />
              Acervo {catalog.rootName}
            </span>
            <h1 className="text-2xl font-bold tracking-tight text-white sm:text-4xl">
              Pronto para continuar sua leitura?
            </h1>
            <p className="text-sm text-zinc-400 sm:text-base">
              {catalog.totalFiles.toLocaleString('pt-BR')} edições indexadas disponíveis sob demanda direto do Google Drive.
            </p>

            <div className="flex flex-wrap items-center gap-4 pt-2 text-xs text-zinc-300">
              <div className="flex items-center gap-1.5">
                <Clock className="h-4 w-4 text-amber-400" />
                <span>{inProgress.length} em andamento</span>
              </div>
              <div className="flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                <span>{completedCount} concluídos</span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenLibrary}
            className="group inline-flex shrink-0 items-center justify-center gap-3 rounded-2xl bg-red-600 px-7 py-4 text-base font-semibold text-white shadow-xl shadow-red-600/25 transition hover:bg-red-500 active:scale-[0.98]"
          >
            <BookOpen className="h-5 w-5" />
            Acessar a Biblioteca
            <ArrowRight className="h-5 w-5 transition-transform group-hover:translate-x-1" />
          </button>
        </div>
      </section>

      {/* Seção Continuar Lendo */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold tracking-tight text-white sm:text-xl">
            Continuar Lendo
          </h2>
          {inProgress.length > 0 && (
            <span className="text-xs text-zinc-400">
              Ordenado pelo acesso mais recente
            </span>
          )}
        </div>

        {inProgress.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/30 px-6 py-12 text-center">
            <BookOpen className="mb-3 h-10 w-10 text-zinc-600" />
            <p className="text-sm font-medium text-zinc-300">
              Você ainda não tem leituras em andamento.
            </p>
            <p className="mt-1 text-xs text-zinc-500">
              Abra a biblioteca para escolher sua primeira HQ.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {inProgress.map((item) => {
              const total = Math.max(1, item.totalPages || 1);
              const pct = Math.min(100, Math.round((item.currentPage / total) * 100));
              return (
                <button
                  key={item.relativePath}
                  type="button"
                  onClick={() => onResumeReading(item)}
                  className="group flex gap-3.5 rounded-2xl border border-zinc-800/90 bg-zinc-900/70 p-3 text-left transition hover:border-zinc-700 hover:bg-zinc-900"
                >
                  <CoverImage
                    coverPath={item.cover}
                    alt={item.title}
                    accessToken={accessToken}
                    rootFolderId={rootFolderId}
                    className="aspect-[2/3] w-20 shrink-0 rounded-xl shadow-md"
                  />
                  <div className="flex min-w-0 flex-1 flex-col justify-between py-0.5">
                    <div>
                      <h3 className="line-clamp-2 text-sm font-semibold text-zinc-100 group-hover:text-white">
                        {item.title}
                      </h3>
                      <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-zinc-400">
                        {formatReadablePath(item.relativePath)}
                      </p>
                    </div>

                    <div className="mt-3 space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] text-zinc-300">
                        <span>
                          Página {item.currentPage} de {item.totalPages || '?'}
                        </span>
                        <span className="font-semibold text-red-400">{pct}%</span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                        <div
                          className="h-full rounded-full bg-red-500 transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </main>
  );
};
