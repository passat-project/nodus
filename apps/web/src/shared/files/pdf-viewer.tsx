import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import * as pdfjs from 'pdfjs-dist';
// Воркер как ассет vite: бандлер отдаёт файл и отдаёт URL (Context7 pdfjs-dist
// integration guide — workerSrc обязателен до первого getDocument).
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ui } from '@nodus/contracts';

import { Button } from '@nodus/ui/components/button';
import { Spinner } from '@nodus/ui/components/spinner';

import { useDocumentTheme } from '../ui/use-document-theme.js';
import { PDFJS_WASM_BASE } from './pdfjs-wasm-url.js';
import { useViewerPrefs } from './viewer-prefs.js';
import { ViewerZoomBar } from './viewer-zoom-bar.js';

/** Тёмный показ PDF (тема портала = тёмный документ, вердикт владельца
 *  28.10): канвас страницы инвертируется CSS-правилом темы в globals.css —
 *  shared не тянет app (направление слоёв). */

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** Масштаб рендера страницы (canvas-пикселей на CSS-пиксель; ×2 — чётко на
 *  ретине без заплаток pdfjs-viewer). */
const DEVICE_SCALE = 2;
const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2];

/** Ширина страницы модалки при 100% (CSS-пиксели). */
const BASE_WIDTH = 820;

/**
 * Просмотр PDF (pdf.js, #138): лента страниц непрерывным скроллом, зум
 * шагами, номер страницы — по прокрутке. Страницы рендерятся лениво
 * (IntersectionObserver): бокс резервируется габаритами сразу — скролл
 * не прыгает, документ не рендерится целиком (100+ страниц не страшны).
 * `fit="width"` (вкладки карточки письма, конвейер «Новые», #55): 100% —
 * по ширине панели; ресайз панели масштабирует холст CSS-ом без
 * перерисовки (канон ресайза — без работы на каждый кадр).
 */
export function PdfViewer({
  url,
  fileName,
  fit,
  initialPage,
  onFailed,
  onFullscreen,
}: {
  url: string;
  fileName: string;
  fit?: 'width';
  /** Целевая страница (1-based) для автоматической прокрутки после загрузки (#1833). */
  initialPage?: number;
  /** Документ не открылся (битый файл, 404): хост решает, чем заменить
   *  тупик «Не удалось открыть документ» (например, карточкой скачивания). */
  onFailed?: () => void;
  /** «На весь экран» — в панели зума вложения. */
  onFullscreen?: () => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  // Сохранённый scrollTop при уходе в `<Activity mode="hidden">` (#1992): браузер
  // сбрасывает scrollTop у `display: none`, восстанавливаем после повторной загрузки `doc`.
  const savedScrollTopRef = useRef<number | null>(null);
  // Колбэк в ref: инлайн-стрелка хоста не должна перезапускать загрузку PDF
  // на каждый рендер (зум/страница).
  const onFailedRef = useRef(onFailed);
  onFailedRef.current = onFailed;
  const [doc, setDoc] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pageNumber, setPageNumber] = useState(1);
  const isDarkTheme = useDocumentTheme() === 'dark';
  const pdfPaperInDark = useViewerPrefs((s) => s.pdfPaperInDark);
  const togglePdfPaperInDark = useViewerPrefs((s) => s.togglePdfPaperInDark);
  const isLightPaper = isDarkTheme && pdfPaperInDark === 'light';

  // Фиксируем позицию прокрутки в `useLayoutEffect` cleanup (выполняется ДО `display: none`).
  useLayoutEffect(() => {
    const container = containerRef.current;
    return () => {
      if (container && container.clientHeight > 0 && container.scrollTop > 0) {
        savedScrollTopRef.current = container.scrollTop;
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    // wasmUrl (#617): pdf.js 6.x грузит декодеры сканов (JBIG2/CCITT/JPX)
    // из WASM-файлов ПО ТРЕБОВАНИЮ — без базы битональные сканы рендерятся
    // мусором (текст письма-скана пропадает, DCT-подпись видна).
    const task = pdfjs.getDocument({ url, wasmUrl: PDFJS_WASM_BASE });
    task.promise
      .then((loaded) => {
        if (!cancelled) setDoc(loaded);
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
          onFailedRef.current?.();
        }
      });
    return () => {
      cancelled = true;
      // Сбрасываем `doc` в `null`, чтобы при возврате из `<Activity>` дочерние `PdfPage`
      // не дергали уничтоженный `PDFDocumentProxy` (#1992).
      setDoc(null);
      void task.destroy();
    };
  }, [url]);

  const zoomIn = useCallback(() => {
    setZoom((z) => ZOOM_STEPS.find((step) => step > z + 0.01) ?? z);
  }, []);
  const zoomOut = useCallback(() => {
    setZoom((z) => [...ZOOM_STEPS].reverse().find((step) => step < z - 0.01) ?? z);
  }, []);

  // Автопереход к найденной странице PDF (#1833) или восстановление позиции после `<Activity>` (#1992).
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !doc) return;
    if (savedScrollTopRef.current !== null) {
      const targetTop = savedScrollTopRef.current;
      savedScrollTopRef.current = null;
      const frame = requestAnimationFrame(() => {
        container.scrollTo({ top: targetTop, behavior: 'auto' });
      });
      return () => cancelAnimationFrame(frame);
    }
    if (!initialPage || initialPage <= 1 || initialPage > doc.numPages) return;
    const frame = requestAnimationFrame(() => {
      const targetEl = container.querySelector<HTMLElement>(`[data-pdf-page="${initialPage}"]`);
      if (targetEl) {
        container.scrollTo({ top: Math.max(0, targetEl.offsetTop - 16), behavior: 'auto' });
        setPageNumber(initialPage);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [doc, initialPage]);

  // Номер страницы по верхней видимой странице.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !doc) return;
    const pages = [...container.querySelectorAll<HTMLElement>('[data-pdf-page]')];
    const onScroll = () => {
      const top = container.scrollTop + 80;
      const visible = pages.find((page) => page.offsetTop + page.offsetHeight > top);
      const index = visible ? Number(visible.dataset.pdfPage) : pages.length;
      setPageNumber(Math.max(1, index || 1));
    };
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => container.removeEventListener('scroll', onScroll);
  }, [doc]);

  const status = useMemo(() => {
    if (failed) return ui.files.pdfOpenError;
    if (doc) return `${pageNumber} ${ui.files.pdfPageOf} ${doc.numPages}`;
    return ui.files.pdfLoading;
  }, [failed, doc, pageNumber]);

  return (
    <div data-pdf-paper={isLightPaper ? 'light' : undefined} className="flex size-full flex-col">
      <ViewerZoomBar
        leading={status}
        leadingTitle={fileName}
        percent={Math.round(zoom * 100)}
        canZoomIn={zoom < Math.max(...ZOOM_STEPS)}
        canZoomOut={zoom > Math.min(...ZOOM_STEPS)}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
        onFullscreen={onFullscreen}
        extraActions={
          isDarkTheme ? (
            <Button
              type="button"
              variant="ghost"
              size="default"
              aria-pressed={isLightPaper}
              title={isLightPaper ? ui.files.pdfPaperToDarkTitle : ui.files.pdfPaperToLightTitle}
              onClick={togglePdfPaperInDark}
              className="h-[28px] gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              {isLightPaper ? (
                <Moon className="size-[14px] shrink-0" strokeWidth={1.75} />
              ) : (
                <Sun className="size-[14px] shrink-0" strokeWidth={1.75} />
              )}
              <span className="optical-center whitespace-nowrap">
                {isLightPaper ? ui.files.pdfPaperToDark : ui.files.pdfPaperToLight}
              </span>
            </Button>
          ) : undefined
        }
      />
      <div
        ref={containerRef}
        className="relative min-h-0 flex-1 overflow-auto bg-muted/40 px-4 py-4"
      >
        {failed ? (
          <p className="py-16 text-center text-sm text-muted-foreground">{ui.files.pdfOpenError}</p>
        ) : !doc ? (
          <div className="grid place-items-center py-16">
            <Spinner className="size-5" />
          </div>
        ) : (
          <div className={fit ? 'flex w-full flex-col gap-4' : 'mx-auto flex w-fit flex-col gap-4'}>
            {Array.from({ length: doc.numPages }, (_, i) => (
              <PdfPage key={i} doc={doc} pageNumber={i + 1} zoom={zoom} fit={fit} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Страница с ленивым рендером: бокс резервируется пропорцией сразу. */
function PdfPage({
  doc,
  pageNumber,
  zoom,
  fit,
}: {
  doc: pdfjs.PDFDocumentProxy;
  pageNumber: number;
  zoom: number;
  fit?: 'width';
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visible, setVisible] = useState(pageNumber <= 3);
  const [aspect, setAspect] = useState(1 / 1.414);

  useEffect(() => {
    const el = canvasRef.current?.closest('[data-pdf-page]') ?? canvasRef.current;
    if (!el) return;
    // PERF-11: держим отрендеренными только страницы в окне ~±2–3 экрана;
    // ушедшие далеко страницы освобождают битмап (`width = 0; height = 0`).
    const observer = new IntersectionObserver(
      (entries) => {
        const intersecting = entries.some((entry) => entry.isIntersecting);
        setVisible(intersecting);
      },
      { rootMargin: '1200px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) {
      const canvas = canvasRef.current;
      if (canvas && (canvas.width > 0 || canvas.height > 0)) {
        canvas.width = 0;
        canvas.height = 0;
      }
      return;
    }
    let cancelled = false;
    let renderTask: pdfjs.RenderTask | null = null;
    doc
      .getPage(pageNumber)
      .then((page) => {
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        setAspect(base.width / base.height);
        const canvas = canvasRef.current;
        if (!canvas) return;
        // По ширине: битмап под текущую ширину бокса (скрытая вкладка — база),
        // дальше холст тянет CSS; иначе — фиксированная ширина модалки.
        const boxWidth = canvas.parentElement?.clientWidth ?? 0;
        const cssWidth = fit ? Math.max(boxWidth, BASE_WIDTH * zoom) : BASE_WIDTH * zoom;
        const viewport = page.getViewport({ scale: (cssWidth / base.width) * DEVICE_SCALE });
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        canvas.style.width = fit ? '100%' : `${cssWidth}px`;
        canvas.style.height = 'auto';
        // v6-контракт рендера: передаём сам canvas (canvasContext — deprecated).
        renderTask = page.render({ canvas, viewport });
        return renderTask.promise;
      })
      .catch(() => {
        /* страница не отрендерилась — пустой бокс остаётся */
      });
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, pageNumber, zoom, visible, fit]);

  return (
    <div
      data-pdf-page={pageNumber}
      className="mx-auto shrink-0 overflow-hidden rounded-[8px] border bg-card shadow-none"
      style={{
        aspectRatio: `${aspect}`,
        // Зарезервированная ширина в обоих режимах исключает скачок геометрии при ленивой подгрузке
        // и обеспечивает точный переход к `initialPage >= 4` на многостраничных PDF (#1833).
        width: fit ? `${zoom * 100}%` : `${BASE_WIDTH * zoom}px`,
      }}
    >
      <canvas ref={canvasRef} className="block size-full" />
    </div>
  );
}
