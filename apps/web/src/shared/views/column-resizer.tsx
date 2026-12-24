import { useCallback, useEffect, useRef } from 'react';
import { ui, VIEW_FIELD_MAX_WIDTH } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { uiPx } from '../ui/ui-scale.js';

/** Модификаторы жеста ресайза колонки (#1836). */
export interface ColumnResizeOptions {
  /** Зажат `Shift`: перераспределение ширины с соседней колонкой справа (модель AG Grid). */
  shiftKey?: boolean;
}

/** Ширина прикраевой зоны автоскролла при перетаскивании ручки к краю окна, px. */
const AUTOSCROLL_EDGE_PX = 40;
/** Максимальная скорость автоскролла при удержании ручки у края окна, px/мс (~720 px/с). */
const AUTOSCROLL_MAX_SPEED = 0.72;

/**
 * Ручка регулировки ширины колонки (правая грань хедера таблицы), модель
 * AG Grid/Excel (#1490, #1836):
 * - обычный drag меняет только свою колонку в пределах `minWidth..maxWidth` 1:1
 *   за курсором, при подводе к краю окна плавно докручивает таблицу вслед за ручкой;
 * - `Shift + drag` перераспределяет ширину с соседней колонкой справа, сохраняя
 *   общую ширину таблицы неизменной;
 * - двойной клик или `Enter` — автоподбор ширины по контенту (Excel);
 * - клавиатура (ARIA Window Splitter): `←`/`→` — шаг 8px (с `Shift` — с соседом).
 */
export function ColumnResizer({
  width,
  minWidth,
  maxWidth = VIEW_FIELD_MAX_WIDTH,
  isLast = false,
  isSticky = false,
  isPinned = false,
  onResize,
  onResizeStart,
  onResizeEnd,
  onAutoFit,
}: {
  width: number;
  minWidth: number;
  maxWidth?: number;
  /** Последняя видимая колонка: ручка ставится внутрь правого края, не раздувая `scrollWidth`. */
  isLast?: boolean;
  /** Правая граница последней закреплённой колонки: ручка центрируется точно по вертикальному шву `border-r`. */
  isSticky?: boolean;
  /** Колонка закреплена (`position: sticky`): не сдвигается от `scrollLeft`, поэтому дельта скролла и автоскролл отключены. */
  isPinned?: boolean;
  onResize: (width: number, options?: ColumnResizeOptions) => void;
  /** Старт перетаскивания мышью: таблица замораживает авто-раскладку на время drag. */
  onResizeStart?: () => void;
  /** Завершение перетаскивания: финальная ширина при сдвиге или `null` при клике/отмене. */
  onResizeEnd?: (width: number | null, options?: ColumnResizeOptions) => void;
  /** Двойной клик — автоподбор по контенту (Excel). */
  onAutoFit?: () => void;
}) {
  const drag = useRef<{
    startX: number;
    startWidth: number;
    startScrollLeft: number;
    lastClientX: number;
    lastWidth: number;
    shiftKey: boolean;
    moved: boolean;
    scroller: HTMLElement | null;
    rafId: number;
    lastFrameTime: number;
  } | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  // Гарантированная очистка глобальных слушателей, rAF и стилей body при размонтировании в drag.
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
      const scroller = event.currentTarget.closest<HTMLElement>('[role="table"]');
      const startWidth = Math.round(width);
      const startScrollLeft = scroller?.scrollLeft ?? 0;
      drag.current = {
        startX: event.clientX,
        startWidth,
        startScrollLeft,
        lastClientX: event.clientX,
        lastWidth: startWidth,
        shiftKey: event.shiftKey,
        moved: false,
        scroller,
        rafId: 0,
        lastFrameTime: 0,
      };
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'col-resize';
      onResizeStart?.();

      const emitWidth = () => {
        const state = drag.current;
        if (!state) return;
        const scrollDelta =
          !isPinned && state.scroller ? state.scroller.scrollLeft - state.startScrollLeft : 0;
        const next = clamp(state.startWidth + (state.lastClientX - state.startX) + scrollDelta);
        if (next === state.lastWidth) return;
        state.lastWidth = next;
        state.moved = true;
        if (state.shiftKey) onResize(next, { shiftKey: true });
        else onResize(next);
      };

      const stopAutoScroll = () => {
        const state = drag.current;
        if (!state || !state.rafId) return;
        cancelAnimationFrame(state.rafId);
        state.rafId = 0;
        state.lastFrameTime = 0;
      };

      const stepAutoScroll = (now: number) => {
        const state = drag.current;
        if (!state || isPinned || !state.scroller || state.shiftKey) {
          stopAutoScroll();
          return;
        }
        const rect = state.scroller.getBoundingClientRect();
        if (rect.width <= 0) {
          stopAutoScroll();
          return;
        }
        const dt = state.lastFrameTime ? Math.min(32, now - state.lastFrameTime) : 16;
        state.lastFrameTime = now;

        const rightEdge = rect.right - AUTOSCROLL_EDGE_PX;
        const leftEdge = rect.left + AUTOSCROLL_EDGE_PX;
        let dir = 0;
        let depth = 0;
        if (state.lastClientX > rightEdge && state.lastWidth < maxWidth) {
          dir = 1;
          depth = Math.min(1, (state.lastClientX - rightEdge) / AUTOSCROLL_EDGE_PX);
        } else if (
          state.lastClientX < leftEdge &&
          state.scroller.scrollLeft > 0 &&
          state.lastWidth > minWidth
        ) {
          dir = -1;
          depth = Math.min(1, (leftEdge - state.lastClientX) / AUTOSCROLL_EDGE_PX);
        }

        if (dir === 0) {
          stopAutoScroll();
          return;
        }

        const speed = AUTOSCROLL_MAX_SPEED * Math.max(0.2, depth);
        const delta = dir * speed * dt;
        // При росте вправо сначала наращиваем ширину колонки (увеличивая scrollWidth),
        // затем докручиваем контейнер вслед за ручкой; разницу между добавленной шириной
        // и фактическим сдвигом `scrollLeft` переносим в `startWidth`, чтобы при следующем
        // `pointermove` не происходил откат ширины до обновления DOM.
        if (dir > 0) {
          const prevWidth = state.lastWidth;
          const prevScroll = state.scroller.scrollLeft;
          const next = clamp(prevWidth + Math.ceil(delta));
          const widthDelta = next - prevWidth;
          if (widthDelta > 0) {
            state.lastWidth = next;
            state.moved = true;
            onResize(next);
          }
          state.scroller.scrollLeft = prevScroll + delta;
          const actualScroll = state.scroller.scrollLeft - prevScroll;
          state.startWidth += widthDelta - actualScroll;
        } else {
          state.scroller.scrollLeft = Math.max(0, state.scroller.scrollLeft + delta);
          emitWidth();
        }
        state.rafId = requestAnimationFrame(stepAutoScroll);
      };

      const onMove = (e: PointerEvent) => {
        const state = drag.current;
        if (!state) return;
        // Потеря `pointerup` за пределами окна браузера/WebView2: левая кнопка отпущена → завершаем drag.
        if (e.pointerType === 'mouse' && (e.buttons & 1) === 0) {
          finish(true);
          return;
        }
        state.lastClientX = e.clientX;
        state.shiftKey = e.shiftKey;
        emitWidth();
        if (!isPinned && state.scroller && !state.shiftKey) {
          const rect = state.scroller.getBoundingClientRect();
          const nearRight =
            e.clientX > rect.right - AUTOSCROLL_EDGE_PX && state.lastWidth < maxWidth;
          const nearLeft =
            e.clientX < rect.left + AUTOSCROLL_EDGE_PX &&
            state.scroller.scrollLeft > 0 &&
            state.lastWidth > minWidth;
          if ((nearRight || nearLeft) && !state.rafId) {
            state.lastFrameTime = performance.now();
            state.rafId = requestAnimationFrame(stepAutoScroll);
          } else if (!nearRight && !nearLeft && state.rafId) {
            stopAutoScroll();
          }
        } else if (state.rafId) {
          stopAutoScroll();
        }
      };

      const finish = (commit: boolean) => {
        const state = drag.current;
        if (state?.rafId) cancelAnimationFrame(state.rafId);
        drag.current = null;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        // pointercancel и blur завершают ресайз: иначе drag.current и rAF остаются
        // живыми при потере фокуса окна / WebView2.
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('blur', onCancel);
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
        cleanupRef.current = null;
        const finalWidth = commit && state?.moved ? state.lastWidth : null;
        if (state?.shiftKey) onResizeEnd?.(finalWidth, { shiftKey: true });
        else onResizeEnd?.(finalWidth);
      };

      const onUp = () => finish(true);
      const onCancel = () => finish(false);

      cleanupRef.current = () => finish(false);
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('blur', onCancel);
    },
    [width, minWidth, maxWidth, isPinned, clamp, onResize, onResizeStart, onResizeEnd],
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
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          const next = clamp(width - uiPx(8));
          if (e.shiftKey) onResize(next, { shiftKey: true });
          else onResize(next);
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          const next = clamp(width + uiPx(8));
          if (e.shiftKey) onResize(next, { shiftKey: true });
          else onResize(next);
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          onAutoFit?.();
        }
      }}
      className={cn(
        // Позиционируем ручку строго по центру зазора `gap-3` (0.75rem) между колонками,
        // чтобы она не перекрывала стрелку сортировки у колонок с `align: 'end'`;
        // у последней колонки ставим внутрь правого края, не раздувая `scrollWidth`.
        'absolute top-0 z-10 h-full w-3 cursor-col-resize touch-none',
        isLast ? 'right-0' : isSticky ? '-right-1.5' : '-right-3',
        'after:absolute after:top-1/4 after:left-1/2 after:h-1/2 after:w-px after:-translate-x-1/2 after:bg-border after:transition-colors hover:after:bg-input',
        'focus-visible:outline-2 focus-visible:outline-ring',
      )}
    />
  );
}
