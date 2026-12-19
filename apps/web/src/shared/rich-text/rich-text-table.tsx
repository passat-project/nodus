import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, Maximize2, WrapText, X } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogTitle } from '@nodus/ui/components/dialog';
import { cn } from '@nodus/ui/lib/utils';

const t = ui.richText;

/** Данные о размере таблицы для бейджа и включения липкой первой колонки. */
interface TableDimensions {
  rows: number;
  cols: number;
}

/** Состояние переполнения контейнера прокрутки для показа подсказок по краям. */
interface ScrollOverflow {
  left: boolean;
  right: boolean;
  bottom: boolean;
}

/** Экранирует спецсимволы HTML для безопасной сериализации ячеек при копировании. */
function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** Извлекает матрицу строк и ячеек из отрендеренного DOM-элемента таблицы. */
function readTableMatrix(table: HTMLTableElement): {
  headerRows: string[][];
  bodyRows: string[][];
  cols: number;
} {
  const headerRows: string[][] = [];
  const bodyRows: string[][] = [];
  let maxCols = 0;

  const collect = (section: HTMLTableSectionElement | null, target: string[][]) => {
    if (!section) return;
    for (const row of Array.from(section.rows)) {
      const cells = Array.from(row.cells).map((cell) =>
        (cell.textContent ?? '').replace(/\s+/gu, ' ').trim(),
      );
      if (cells.length > maxCols) maxCols = cells.length;
      target.push(cells);
    }
  };

  collect(table.tHead, headerRows);
  for (const body of Array.from(table.tBodies)) {
    collect(body, bodyRows);
  }
  collect(table.tFoot, bodyRows);

  return { headerRows, bodyRows, cols: maxCols };
}

/**
 * Копирует таблицу в буфер обмена в двух форматах одновременно:
 * - `text/plain`: TSV (удобно вставлять в Excel, Google Таблицы, 1С);
 * - `text/html`: чистая экранированная `<table>` (Word, Outlook, Notion, чат).
 */
async function copyTableToClipboard(table: HTMLTableElement): Promise<boolean> {
  const { headerRows, bodyRows } = readTableMatrix(table);
  const allRows = [...headerRows, ...bodyRows];
  if (allRows.length === 0) return false;

  const tsv = allRows
    .map((row) => row.map((cell) => cell.replaceAll('\t', ' ').replaceAll('\n', ' ')).join('\t'))
    .join('\n');

  const renderSection = (
    rows: string[][],
    tag: 'thead' | 'tbody',
    cellTag: 'th' | 'td',
  ): string => {
    if (rows.length === 0) return '';
    const body = rows
      .map(
        (row) => `<tr>${row.map((c) => `<${cellTag}>${escapeHtml(c)}</${cellTag}>`).join('')}</tr>`,
      )
      .join('');
    return `<${tag}>${body}</${tag}>`;
  };
  const html = `<table>${renderSection(headerRows, 'thead', 'th')}${renderSection(bodyRows, 'tbody', 'td')}</table>`;

  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([tsv], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        }),
      ]);
      return true;
    }
  } catch {
    // Фоллбэк на plain-text, если браузер/WebView запретил запись text/html.
  }

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(tsv);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

/** Вычисляет активные стороны переполнения прокручиваемого контейнера. */
function measureOverflow(el: HTMLDivElement): ScrollOverflow {
  const maxX = Math.max(0, el.scrollWidth - el.clientWidth);
  const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
  return {
    left: el.scrollLeft > 2,
    right: maxX - el.scrollLeft > 2,
    bottom: maxY - el.scrollTop > 2,
  };
}

export interface RichTextTableProps {
  children?: ReactNode;
  /** Компактный режим для пузыря чата (ограничение высоты + более плотные отступы). */
  isChat?: boolean;
}

/**
 * Обёртка Markdown-таблицы для `RichTextView`:
 * - тонкая шапка с размером (`строки × колонки`), кнопками «Копировать» и «Развернуть»;
 * - локальная прокрутка по X (и по Y в чате с липкой шапкой `sticky top-0`);
 * - динамические fade-подсказки, когда справа/слева/снизу скрыты данные;
 * - полноэкранное окно просмотра с закреплённой шапкой и первой колонкой (при ≥ 3 колонках).
 */
export function RichTextTable({ children, isChat = false }: RichTextTableProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  const [dims, setDims] = useState<TableDimensions | null>(null);
  const [overflow, setOverflow] = useState<ScrollOverflow>({
    left: false,
    right: false,
    bottom: false,
  });
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [wrapCells, setWrapCells] = useState(true);

  const updateMetrics = useCallback(() => {
    const scrollEl = scrollRef.current;
    if (scrollEl) setOverflow(measureOverflow(scrollEl));
    const tableEl = tableRef.current;
    if (tableEl) {
      const rows = tableEl.rows.length;
      const cols = Array.from(tableEl.rows).reduce(
        (max, row) => Math.max(max, row.cells.length),
        0,
      );
      setDims((prev) => (prev && prev.rows === rows && prev.cols === cols ? prev : { rows, cols }));
    }
  }, []);

  useEffect(() => {
    updateMetrics();
    const scrollEl = scrollRef.current;
    const tableEl = tableRef.current;
    if (!scrollEl || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateMetrics);
    observer.observe(scrollEl);
    if (tableEl) observer.observe(tableEl);
    return () => observer.disconnect();
  }, [updateMetrics, children]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopy = useCallback(async () => {
    const tableEl = tableRef.current;
    if (!tableEl) return;
    const ok = await copyTableToClipboard(tableEl);
    if (!ok) return;
    setCopied(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
  }, []);

  const hasOverflow = overflow.left || overflow.right || overflow.bottom;
  const stickyFirstCol = (dims?.cols ?? 0) >= 3;
  const sizeLabel = dims ? t.tableSize(dims.rows, dims.cols) : t.table;

  return (
    <div
      data-slot="rt-table"
      data-no-swipe=""
      className={cn('rt-table-frame relative w-full min-w-0', isChat ? 'my-1.5' : 'my-2.5')}
    >
      {/* Тонкая встроенная шапка с габаритом и действиями — не перекрывает заголовки колонок. */}
      <div className="rt-table-bar flex h-[1.6rem] items-center justify-between gap-2 px-2">
        <span className="rt-table-meta flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
          <span>{sizeLabel}</span>
          {overflow.right ? <span className="sr-only">{t.tableScrollHint}</span> : null}
        </span>
        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={(event) => {
              event.stopPropagation();
              void handleCopy();
            }}
            title={copied ? t.tableCopied : t.tableCopy}
            aria-label={copied ? t.tableCopied : t.tableCopy}
            className="rt-table-action size-[1.2rem] rounded"
          >
            {copied ? (
              <Check className="size-[0.7rem]" aria-hidden />
            ) : (
              <Copy className="size-[0.7rem]" aria-hidden />
            )}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={(event) => {
              event.stopPropagation();
              setExpanded(true);
            }}
            title={t.tableExpand}
            aria-label={t.tableExpand}
            className="rt-table-action size-[1.2rem] rounded"
          >
            <Maximize2 className="size-[0.7rem]" aria-hidden />
          </Button>
        </div>
      </div>

      {/* Контейнер локальной прокрутки с динамическими fade-подсказками по краям. */}
      <div className="relative min-w-0" data-overflow={hasOverflow || undefined}>
        <div
          ref={scrollRef}
          data-slot="rt-table-scroll"
          onScroll={updateMetrics}
          className={cn('rt-table-scroll overflow-auto', isChat && 'max-h-[16rem]')}
        >
          <table ref={tableRef} className="rt-table w-max min-w-full border-collapse text-[13px]">
            {children}
          </table>
        </div>
        {overflow.left ? (
          <div
            className="rt-table-fade-left pointer-events-none absolute inset-y-0 left-0 w-5"
            aria-hidden
          />
        ) : null}
        {overflow.right ? (
          <div
            className="rt-table-fade-right pointer-events-none absolute inset-y-0 right-0 w-6"
            aria-hidden
          />
        ) : null}
        {overflow.bottom ? (
          <div
            className="rt-table-fade-bottom pointer-events-none absolute inset-x-0 bottom-0 h-6"
            aria-hidden
          />
        ) : null}
      </div>

      {/* Полноэкранное окно просмотра широкой/длинной таблицы. */}
      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent
          showCloseButton={false}
          className="flex max-h-[88vh] w-[min(96vw,78rem)] max-w-none flex-col gap-0 overflow-hidden bg-card p-0 sm:max-w-[min(96vw,78rem)]"
        >
          <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
            <div className="flex min-w-0 items-baseline gap-2">
              <DialogTitle className="text-[15px] font-semibold text-foreground">
                {t.table}
              </DialogTitle>
              {dims ? (
                <span className="font-mono text-[12px] text-muted-foreground tabular-nums">
                  {sizeLabel}
                </span>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="default"
                onClick={() => setWrapCells((prev) => !prev)}
                className={cn(
                  'gap-1.5 whitespace-nowrap',
                  wrapCells && 'bg-accent text-foreground',
                )}
              >
                <WrapText className="size-[0.8rem]" aria-hidden />
                <span className="optical-center">{wrapCells ? t.tableWrapOn : t.tableWrapOff}</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="default"
                onClick={() => void handleCopy()}
                className="gap-1.5 whitespace-nowrap"
              >
                {copied ? (
                  <Check className="size-[0.8rem]" aria-hidden />
                ) : (
                  <Copy className="size-[0.8rem]" aria-hidden />
                )}
                <span className="optical-center">{copied ? t.tableCopied : t.tableCopy}</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => setExpanded(false)}
                title={t.tableClose}
                aria-label={t.tableClose}
                className="size-8 shrink-0"
              >
                <X className="size-[0.8rem]" aria-hidden />
              </Button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto" data-no-swipe="">
            <table
              className={cn(
                'rt-table rt-table-expanded w-max min-w-full border-collapse text-[13px]',
                stickyFirstCol && 'rt-table-sticky-first',
                !wrapCells && 'rt-table-nowrap',
              )}
            >
              {children}
            </table>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
