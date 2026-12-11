import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ScrollText,
  Settings,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import type { CatalogFile, ReadingMode } from '../types/catalog';
import { DriveAuthError, openAndDownloadPdf } from '../services/googleDrive';
import { formatBytes, formatReadablePath } from '../utils/catalogUtils';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

interface PdfReaderProps {
  file: CatalogFile;
  initialPage: number;
  readingMode: ReadingMode;
  previousChapter: CatalogFile | null;
  nextChapter: CatalogFile | null;
  accessToken: string;
  rootFolderId: string;
  onChangeReadingMode: (mode: ReadingMode) => void;
  onProgressUpdate: (file: CatalogFile, currentPage: number, totalPages: number) => void;
  onOpenChapter: (targetFile: CatalogFile) => void;
  onAuthExpired?: () => void;
  onClose: () => void;
}

interface VerticalPageSlotProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  shouldRender: boolean;
  defaultAspectRatio: number;
  containerWidth: number;
  onRegisterRef: (pageNum: number, el: HTMLDivElement | null) => void;
}

const VerticalPageSlot: React.FC<VerticalPageSlotProps> = ({
  pdfDoc,
  pageNumber,
  shouldRender,
  defaultAspectRatio,
  containerWidth,
  onRegisterRef,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [aspectRatio, setAspectRatio] = useState(defaultAspectRatio);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (!shouldRender) {
      // Libera memória de GPU/RAM quando a página sai da janela (viewport +/- 2 páginas)
      canvas.width = 0;
      canvas.height = 0;
      return;
    }

    let cancelled = false;
    let renderTask: RenderTask | null = null;

    (async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const ratio = baseViewport.height / baseViewport.width;
        setAspectRatio(ratio);

        const targetCssWidth = Math.min(containerWidth || window.innerWidth, 960);
        const cssScale = targetCssWidth / baseViewport.width;
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        const viewport = page.getViewport({ scale: cssScale * dpr });

        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${Math.floor(targetCssWidth)}px`;
        canvas.style.height = `${Math.floor(targetCssWidth * ratio)}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        renderTask = page.render({ canvasContext: ctx, viewport });
        await renderTask.promise;
      } catch {
        // Ignora cancelamentos de renderização ao rolar rápido
      }
    })();

    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // noop
        }
      }
    };
  }, [pdfDoc, pageNumber, shouldRender, containerWidth]);

  const displayWidth = Math.min(containerWidth || 800, 960);
  const estimatedHeight = Math.floor(displayWidth * aspectRatio);

  return (
    <div
      ref={(el) => onRegisterRef(pageNumber, el)}
      data-page-number={pageNumber}
      style={{ minHeight: `${estimatedHeight}px`, width: `${displayWidth}px` }}
      className="relative mx-auto flex items-center justify-center bg-zinc-900/40"
    >
      <canvas ref={canvasRef} className="block max-w-full shadow-2xl" />
      {!shouldRender && (
        <span className="pointer-events-none absolute text-xs text-zinc-600">
          Página {pageNumber}
        </span>
      )}
    </div>
  );
};

export const PdfReader: React.FC<PdfReaderProps> = ({
  file,
  initialPage,
  readingMode,
  previousChapter,
  nextChapter,
  accessToken,
  rootFolderId,
  onChangeReadingMode,
  onProgressUpdate,
  onOpenChapter,
  onAuthExpired,
  onClose,
}) => {
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [totalPages, setTotalPages] = useState(file.pageCount || 1);
  const [currentPage, setCurrentPage] = useState(Math.max(1, initialPage || 1));
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [downloadInfo, setDownloadInfo] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [hudVisible, setHudVisible] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editingPage, setEditingPage] = useState(false);
  const [pageInput, setPageInput] = useState('');

  const [containerWidth, setContainerWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 800,
  );
  const [defaultAspectRatio, setDefaultAspectRatio] = useState(1.5);

  const singleCanvasRef = useRef<HTMLCanvasElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const touchStartX = useRef<number | null>(null);
  const hasRestoredScroll = useRef(false);

  // Atualiza largura disponível ao redimensionar
  useEffect(() => {
    const onResize = () => setContainerWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Carrega o PDF do Google Drive
  useEffect(() => {
    const abortController = new AbortController();
    let loadedDoc: PDFDocumentProxy | null = null;

    setLoading(true);
    setError(null);
    setDownloadProgress(0);
    setDownloadInfo('Localizando arquivo no Google Drive...');
    setPdfDoc(null);
    hasRestoredScroll.current = false;

    const startPage = Math.max(1, initialPage || 1);
    setCurrentPage(startPage);

    (async () => {
      try {
        const buffer = await openAndDownloadPdf(
          accessToken,
          rootFolderId,
          file,
          (pct, loaded, total) => {
            setDownloadProgress(pct);
            if (total > 0) {
              setDownloadInfo(`${formatBytes(loaded)} / ${formatBytes(total)}`);
            }
          },
          abortController.signal,
        );

        if (abortController.signal.aborted) return;

        setDownloadInfo('Processando páginas...');
        const loadingTask = pdfjsLib.getDocument({ data: buffer });
        loadedDoc = await loadingTask.promise;

        if (abortController.signal.aborted) {
          await loadedDoc.destroy();
          return;
        }

        const numPages = loadedDoc.numPages;
        const firstPage = await loadedDoc.getPage(1);
        const vp = firstPage.getViewport({ scale: 1 });
        setDefaultAspectRatio(vp.height / vp.width);

        const clampedPage = Math.min(Math.max(1, startPage), numPages);
        setTotalPages(numPages);
        setCurrentPage(clampedPage);
        setPdfDoc(loadedDoc);
        setLoading(false);

        onProgressUpdate(file, clampedPage, numPages);
      } catch (err) {
        if (abortController.signal.aborted) return;
        if (err instanceof DriveAuthError) {
          onAuthExpired?.();
          return;
        }
        setError(err instanceof Error ? err.message : 'Erro ao abrir arquivo PDF.');
        setLoading(false);
      }
    })();

    return () => {
      abortController.abort();
      if (loadedDoc) {
        loadedDoc.destroy().catch(() => {});
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.relativePath, accessToken, rootFolderId]);

  // Notifica progresso sempre que currentPage mudar após o PDF carregar
  useEffect(() => {
    if (!pdfDoc) return;
    onProgressUpdate(file, currentPage, totalPages);
  }, [pdfDoc, file, currentPage, totalPages, onProgressUpdate]);

  // Renderização no modo Página a Página (Livro)
  useEffect(() => {
    if (!pdfDoc || readingMode !== 'paged') return;
    const canvas = singleCanvasRef.current;
    if (!canvas) return;

    let cancelled = false;
    let renderTask: RenderTask | null = null;

    (async () => {
      try {
        const page = await pdfDoc.getPage(currentPage);
        if (cancelled) return;

        const baseVp = page.getViewport({ scale: 1 });
        const maxW = window.innerWidth;
        const maxH = window.innerHeight;
        const fitScale = Math.min(maxW / baseVp.width, maxH / baseVp.height);
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        const viewport = page.getViewport({ scale: fitScale * dpr });

        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${Math.floor(baseVp.width * fitScale)}px`;
        canvas.style.height = `${Math.floor(baseVp.height * fitScale)}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        renderTask = page.render({ canvasContext: ctx, viewport });
        await renderTask.promise;
      } catch {
        // Ignora cancelamento ao trocar de página rapidamente
      }
    })();

    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // noop
        }
      }
    };
  }, [pdfDoc, readingMode, currentPage, containerWidth]);

  // Scroll inicial para a página salva no modo vertical
  useEffect(() => {
    if (!pdfDoc || readingMode !== 'vertical' || hasRestoredScroll.current) return;
    hasRestoredScroll.current = true;

    if (currentPage > 1) {
      requestAnimationFrame(() => {
        const targetEl = pageRefs.current.get(currentPage);
        if (targetEl) {
          targetEl.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
      });
    }
  }, [pdfDoc, readingMode, currentPage]);

  // Detecta página atual pelo centro da tela no modo Rolagem Infinita
  useEffect(() => {
    if (!pdfDoc || readingMode !== 'vertical') return;
    const container = scrollContainerRef.current;
    if (!container) return;

    let rafId = 0;
    const handleScroll = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        const viewportCenter = window.innerHeight / 2;
        let closestPage = currentPage;
        let minDistance = Infinity;

        pageRefs.current.forEach((el, pageNum) => {
          const rect = el.getBoundingClientRect();
          const elCenter = rect.top + rect.height / 2;
          const dist = Math.abs(elCenter - viewportCenter);
          if (dist < minDistance) {
            minDistance = dist;
            closestPage = pageNum;
          }
        });

        if (closestPage !== currentPage) {
          setCurrentPage(closestPage);
        }
      });
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [pdfDoc, readingMode, currentPage]);

  const jumpToPage = useCallback(
    (targetPage: number) => {
      const clamped = Math.min(Math.max(1, targetPage), totalPages);
      setCurrentPage(clamped);
      if (readingMode === 'vertical') {
        const el = pageRefs.current.get(clamped);
        if (el) {
          el.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
      }
    },
    [totalPages, readingMode],
  );

  // Atalhos de teclado no PC
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (editingPage) return;
      if (e.key === 'Escape') {
        onClose();
      } else if (readingMode === 'paged') {
        if (e.key === 'ArrowRight' || e.key === ' ') {
          e.preventDefault();
          jumpToPage(currentPage + 1);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          jumpToPage(currentPage - 1);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [readingMode, currentPage, editingPage, jumpToPage, onClose]);

  const registerPageRef = useCallback((pageNum: number, el: HTMLDivElement | null) => {
    if (el) {
      pageRefs.current.set(pageNum, el);
    } else {
      pageRefs.current.delete(pageNum);
    }
  }, []);

  const pagesArray = useMemo(
    () => Array.from({ length: totalPages }, (_, idx) => idx + 1),
    [totalPages],
  );

  const handlePageSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseInt(pageInput, 10);
    if (!Number.isNaN(parsed)) {
      jumpToPage(parsed);
    }
    setEditingPage(false);
  };

  const handlePagedTap = (e: React.MouseEvent<HTMLDivElement>) => {
    if (settingsOpen) {
      setSettingsOpen(false);
      return;
    }
    const width = window.innerWidth;
    const x = e.clientX;
    if (x < width * 0.25) {
      jumpToPage(currentPage - 1);
    } else if (x > width * 0.75) {
      jumpToPage(currentPage + 1);
    } else {
      setHudVisible((v) => !v);
    }
  };

  const isNearEnd = totalPages > 0 && currentPage / totalPages >= 0.95;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-zinc-950 text-zinc-100 select-none">
      {/* Barra Superior (HUD) */}
      <header
        className={`fixed inset-x-0 top-0 z-30 flex items-center justify-between gap-3 border-b border-zinc-800/80 bg-zinc-950/90 px-3 py-2.5 backdrop-blur-md transition-transform duration-200 sm:px-5 ${
          hudVisible ? 'translate-y-0' : '-translate-y-full'
        }`}
      >
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-zinc-900 text-zinc-200 transition hover:bg-zinc-800 hover:text-white"
            title="Voltar"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold text-white">{file.title}</h1>
            <p className="truncate text-[11px] text-zinc-400">
              {formatReadablePath(file.relativePath)}
            </p>
          </div>
        </div>

        <div className="relative flex items-center gap-2">
          {isNearEnd && (
            <span className="hidden items-center gap-1 rounded-lg bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-300 sm:inline-flex">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Concluído
            </span>
          )}

          <button
            type="button"
            onClick={() => {
              const nextMode = readingMode === 'vertical' ? 'paged' : 'vertical';
              onChangeReadingMode(nextMode);
              if (nextMode === 'vertical') {
                hasRestoredScroll.current = false;
              }
            }}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-zinc-900 px-3 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 hover:text-white"
            title="Alternar modo de leitura"
          >
            {readingMode === 'vertical' ? (
              <>
                <ScrollText className="h-4 w-4 text-red-400" />
                <span className="hidden sm:inline">Rolagem</span>
              </>
            ) : (
              <>
                <BookOpen className="h-4 w-4 text-red-400" />
                <span className="hidden sm:inline">Página</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen((v) => !v)}
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-zinc-900 text-zinc-200 transition hover:bg-zinc-800 hover:text-white"
            title="Configurações de leitura"
          >
            <Settings className="h-5 w-5" />
          </button>

          {settingsOpen && (
            <div className="absolute right-0 top-full z-40 mt-2 w-64 rounded-2xl border border-zinc-800 bg-zinc-900 p-3 shadow-2xl">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Modo de Leitura
              </p>
              <div className="space-y-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onChangeReadingMode('vertical');
                    setSettingsOpen(false);
                    hasRestoredScroll.current = false;
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-xs font-medium transition ${
                    readingMode === 'vertical'
                      ? 'bg-red-600 text-white'
                      : 'bg-zinc-800/60 text-zinc-300 hover:bg-zinc-800'
                  }`}
                >
                  <ScrollText className="h-4 w-4 shrink-0" />
                  <div>
                    <div>Rolagem Infinita</div>
                    <div className="text-[10px] opacity-75">Vertical contínua (Webtoon)</div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onChangeReadingMode('paged');
                    setSettingsOpen(false);
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-xs font-medium transition ${
                    readingMode === 'paged'
                      ? 'bg-red-600 text-white'
                      : 'bg-zinc-800/60 text-zinc-300 hover:bg-zinc-800'
                  }`}
                >
                  <BookOpen className="h-4 w-4 shrink-0" />
                  <div>
                    <div>Página a Página</div>
                    <div className="text-[10px] opacity-75">Toque nas bordas, swipe ou setas</div>
                  </div>
                </button>
              </div>
            </div>
          )}
        </div>
      </header>

      {/* Área Principal de Leitura */}
      {loading ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
          <div className="w-full max-w-xs space-y-2">
            <div className="flex justify-between text-xs text-zinc-300">
              <span>Carregando HQ...</span>
              <span className="font-semibold text-red-400">{downloadProgress}%</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-800">
              <div
                className="h-full rounded-full bg-red-600 transition-all duration-150"
                style={{ width: `${downloadProgress}%` }}
              />
            </div>
            <p className="text-xs text-zinc-500">{downloadInfo}</p>
          </div>
        </div>
      ) : error ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
          <p className="max-w-md text-sm text-red-300">{error}</p>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-zinc-800 px-5 py-2.5 text-sm font-medium text-white hover:bg-zinc-700"
          >
            Voltar à biblioteca
          </button>
        </div>
      ) : readingMode === 'vertical' && pdfDoc ? (
        <div
          ref={scrollContainerRef}
          onClick={() => {
            if (settingsOpen) setSettingsOpen(false);
            else setHudVisible((v) => !v);
          }}
          className="flex-1 overflow-y-auto overflow-x-hidden bg-zinc-950 pt-14 pb-24"
        >
          <div className="flex flex-col items-center gap-2">
            {pagesArray.map((pageNum) => {
              const shouldRender = Math.abs(pageNum - currentPage) <= 2;
              return (
                <VerticalPageSlot
                  key={pageNum}
                  pdfDoc={pdfDoc}
                  pageNumber={pageNum}
                  shouldRender={shouldRender}
                  defaultAspectRatio={defaultAspectRatio}
                  containerWidth={containerWidth}
                  onRegisterRef={registerPageRef}
                />
              );
            })}
          </div>

          {/* Banner Próximo Capítulo ao final do PDF */}
          <div
            onClick={(e) => e.stopPropagation()}
            className="mx-auto my-10 flex max-w-lg flex-col items-center gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/90 p-6 text-center"
          >
            <p className="text-xs uppercase tracking-wider text-zinc-400">Fim do capítulo</p>
            <h3 className="text-base font-semibold text-white">{file.title}</h3>
            {nextChapter ? (
              <button
                type="button"
                onClick={() => onOpenChapter(nextChapter)}
                className="mt-2 inline-flex items-center gap-2 rounded-xl bg-red-600 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-red-600/25 transition hover:bg-red-500"
              >
                <span>Próximo Capítulo: {nextChapter.title}</span>
                <SkipForward className="h-4 w-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                className="mt-2 rounded-xl bg-zinc-800 px-5 py-2.5 text-sm font-medium text-zinc-200 hover:bg-zinc-700"
              >
                Voltar à estante
              </button>
            )}
          </div>
        </div>
      ) : (
        /* Modo Página a Página */
        <div
          onClick={handlePagedTap}
          onTouchStart={(e) => {
            touchStartX.current = e.touches[0]?.clientX ?? null;
          }}
          onTouchEnd={(e) => {
            if (touchStartX.current === null) return;
            const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
            const delta = endX - touchStartX.current;
            touchStartX.current = null;
            if (Math.abs(delta) > 45) {
              if (delta < 0) jumpToPage(currentPage + 1);
              else jumpToPage(currentPage - 1);
            }
          }}
          className="relative flex flex-1 items-center justify-center overflow-hidden bg-zinc-950"
        >
          <canvas ref={singleCanvasRef} className="block max-h-full max-w-full" />

          {/* Setas discretas no desktop */}
          {currentPage > 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                jumpToPage(currentPage - 1);
              }}
              className={`hidden md:flex fixed left-4 top-1/2 -translate-y-1/2 h-11 w-11 items-center justify-center rounded-full bg-zinc-900/70 text-zinc-200 backdrop-blur transition hover:bg-zinc-800 ${
                hudVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
              }`}
              title="Página anterior"
            >
              <ChevronLeft className="h-6 w-6" />
            </button>
          )}

          {currentPage < totalPages && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                jumpToPage(currentPage + 1);
              }}
              className={`hidden md:flex fixed right-4 top-1/2 -translate-y-1/2 h-11 w-11 items-center justify-center rounded-full bg-zinc-900/70 text-zinc-200 backdrop-blur transition hover:bg-zinc-800 ${
                hudVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
              }`}
              title="Próxima página"
            >
              <ChevronRight className="h-6 w-6" />
            </button>
          )}

          {/* Banner flutuante na última página no modo Livro */}
          {currentPage === totalPages && nextChapter && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="fixed bottom-24 left-1/2 z-20 -translate-x-1/2"
            >
              <button
                type="button"
                onClick={() => onOpenChapter(nextChapter)}
                className="inline-flex items-center gap-2 rounded-full bg-red-600 px-5 py-2.5 text-xs font-semibold text-white shadow-xl shadow-red-600/30 transition hover:bg-red-500 sm:text-sm"
              >
                <span>Próximo: {nextChapter.title}</span>
                <SkipForward className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Barra Inferior (Capítulo Anterior + Slider + Salto Rápido + Próximo Capítulo) */}
      <footer
        className={`fixed inset-x-0 bottom-0 z-30 border-t border-zinc-800/80 bg-zinc-950/90 px-4 py-3 backdrop-blur-md transition-transform duration-200 sm:px-6 ${
          hudVisible ? 'translate-y-0' : 'translate-y-full'
        }`}
      >
        <div className="mx-auto flex max-w-4xl items-center gap-3 sm:gap-4">
          {previousChapter && (
            <button
              type="button"
              onClick={() => onOpenChapter(previousChapter)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-100 transition hover:bg-zinc-700 hover:text-white"
              title={`Capítulo anterior: ${previousChapter.title}`}
            >
              <SkipBack className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Anterior</span>
            </button>
          )}

          {/* Indicador clicável Página X / Total */}
          {editingPage ? (
            <form onSubmit={handlePageSubmit} className="flex items-center gap-1">
              <input
                type="number"
                min={1}
                max={totalPages}
                autoFocus
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value)}
                onBlur={() => setEditingPage(false)}
                className="w-16 rounded-lg border border-red-500 bg-zinc-900 px-2 py-1 text-center text-xs font-semibold text-white focus:outline-none"
              />
              <span className="text-xs text-zinc-400">/ {totalPages}</span>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => {
                setPageInput(String(currentPage));
                setEditingPage(true);
              }}
              className="shrink-0 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-200 hover:border-zinc-700"
              title="Clique para ir para uma página específica"
            >
              Página <span className="font-bold text-white">{currentPage}</span> / {totalPages}
            </button>
          )}

          {/* Slider */}
          <input
            type="range"
            min={1}
            max={Math.max(1, totalPages)}
            value={currentPage}
            onChange={(e) => jumpToPage(Number(e.target.value))}
            className="h-1.5 flex-1 cursor-pointer appearance-none rounded-lg bg-zinc-800 accent-red-600"
          />

          {/* Próximo Capítulo */}
          {nextChapter && (
            <button
              type="button"
              onClick={() => onOpenChapter(nextChapter)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 transition hover:bg-red-600 hover:text-white"
              title={`Próximo capítulo: ${nextChapter.title}`}
            >
              <span className="hidden sm:inline">Próximo</span>
              <SkipForward className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </footer>
    </div>
  );
};
