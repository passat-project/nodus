import { useCallback, useEffect, useRef } from 'react';
import { ui, VIEW_FIELD_MAX_WIDTH } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { uiPx } from '../ui/ui-scale.js';

/**
 * Ручка регулировки ширины колонки (правая грань хедера таблицы), модель
 * AG Grid/Excel: drag меняет только свою колонку в пределах min/max, двойной
 * клик — автоподбор ширины по контенту. Без зависимостей: window listeners с
 * гарантированной очисткой при размонтировании. Клавиатура (ARIA Window
 * Splitter, аудит #45): ←/→ — шаг 8px, Enter — автоподбор; aria-valuenow —
 * текущая ширина.
 */
export function ColumnResizer({
  width,
  minWidth,
  maxWidth = VIEW_FIELD_MAX_WIDTH,
  onResize,
  onResizeStart,
  onResizeEnd,
  onAutoFit,
}: {
  width: number;
  minWidth: number;
  maxWidth?: number;
  onResize: (width: number) => void;
  /** Старт перетаскивания мышью: таблица замораживает авто-раскладку на время drag. */
  onResizeStart?: () => void;
  /** Завершение перетаскивания: финальная ширина при сдвиге или `null` при клике/отмене. */
  onResizeEnd?: (width: number | null) => void;
  /** Двойной клик — автоподбор по контенту (Excel). */
  onAutoFit?: () => void;
}) {
  const drag = useRef<{
    startX: number;
    startWidth: number;
    lastWidth: number;
    moved: boolean;
  } | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  // Гарантированная очистка глобальных слушателей и стилей body при размонтировании в drag.
  useEffect(() => () => cleanupRef.current?.(), []);

  const clamp = useCallback(
    (w: number) => Math.round(Math.min(maxWidth, Math.max(minWidth, w))),
    [maxWidth, minWidth],
  );

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLSpanElement>) => {
      // Только основная кнопка мыши: правый/средний клик открывает системное меню
      // (в т.ч. в WebView2), перехватывающее pointerup и оставляющее зависший drag.
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      cleanupRef.current?.();
      const startWidth = Math.round(width);
      drag.current = { startX: event.clientX, startWidth, lastWidth: startWidth, moved: false };
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'col-resize';
      onResizeStart?.();

      const onMove = (e: PointerEvent) => {
        if (!drag.current) return;
        const next = clamp(drag.current.startWidth + (e.clientX - drag.current.startX));
        if (next === drag.current.lastWidth) return;
        drag.current.lastWidth = next;
        drag.current.moved = true;
        onResize(next);
      };

      const finish = (commit: boolean) => {
        const state = drag.current;
        drag.current = null;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        // pointercancel завершает ресайз: иначе drag.current остаётся живым и
        // колонка продолжает тянуться за курсором после отмены жеста.
        window.removeEventListener('pointercancel', onCancel);
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
        cleanupRef.current = null;
        onResizeEnd?.(commit && state?.moved ? state.lastWidth : null);
      };

      const onUp = () => finish(true);
      const onCancel = () => finish(false);

      cleanupRef.current = () => finish(false);
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    },
    [width, clamp, onResize, onResizeStart, onResizeEnd],
  );

  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={ui.common.resizeColumn}
      aria-valuenow={Math.round(width)}
      aria-valuemin={Math.round(minWidth)}
      aria-valuemax={Math.round(maxWidth)}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onAutoFit?.();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'ArrowLeft') onResize(clamp(width - uiPx(8)));
        if (e.key === 'ArrowRight') onResize(clamp(width + uiPx(8)));
        if (e.key === 'Enter') onAutoFit?.();
      }}
      className={cn(
        // Позиционируем ручку строго по центру зазора `gap-3` (0.75rem) между колонками,
        // чтобы она не перекрывала стрелку сортировки у колонок с `align: 'end'` (`Размер`, `Загружен`).
        'absolute top-0 -right-3 z-10 h-full w-3 cursor-col-resize touch-none',
        'after:absolute after:top-1/4 after:left-1/2 after:h-1/2 after:w-px after:-translate-x-1/2 after:bg-border after:transition-colors hover:after:bg-input',
        'focus-visible:outline-2 focus-visible:outline-ring',
      )}
    />
  );
}
