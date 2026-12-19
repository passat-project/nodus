import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, Maximize2 } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import {
  copyTableToClipboard,
  measureTableOverflow,
  type ScrollOverflow,
  type TableDimensions,
} from './rich-text-table-utils.js';

const LazyRichTextTableDialog = lazy(() =>
  import('./rich-text-table-dialog.js').then((m) => ({ default: m.RichTextTableDialog })),
);

const t = ui.richText;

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
 * - ленивое полноэкранное окно просмотра с закреплённой шапкой и первой колонкой.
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

  const updateOverflow = useCallback(() => {
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;
    const next = measureTableOverflow(scrollEl);
    setOverflow((prev) =>
      prev.left === next.left && prev.right === next.right && prev.bottom === next.bottom
        ? prev
        : next,
    );
  }, []);

  const updateDims = useCallback(() => {
    const tableEl = tableRef.current;
    if (!tableEl) return;
    const rows = tableEl.rows.length;
    const cols = Array.from(tableEl.rows).reduce((max, row) => Math.max(max, row.cells.length), 0);
    setDims((prev) => (prev && prev.rows === rows && prev.cols === cols ? prev : { rows, cols }));
  }, []);

  const updateLayout = useCallback(() => {
    updateOverflow();
    updateDims();
  }, [updateOverflow, updateDims]);

  useEffect(() => {
    updateLayout();
    const scrollEl = scrollRef.current;
    const tableEl = tableRef.current;
    if (!scrollEl || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateLayout);
    observer.observe(scrollEl);
    if (tableEl) observer.observe(tableEl);
    return () => observer.disconnect();
  }, [updateLayout]);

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
          onScroll={updateOverflow}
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

      {/* Ленивое полноэкранное окно просмотра широкой/длинной таблицы. */}
      {expanded ? (
        <Suspense fallback={null}>
          <LazyRichTextTableDialog
            open={expanded}
            onOpenChange={setExpanded}
            sizeLabel={sizeLabel}
            hasDims={dims !== null}
            stickyFirstCol={stickyFirstCol}
            wrapCells={wrapCells}
            onToggleWrap={() => setWrapCells((prev) => !prev)}
            copied={copied}
            onCopy={() => void handleCopy()}
          >
            {children}
          </LazyRichTextTableDialog>
        </Suspense>
      ) : null}
    </div>
  );
}
