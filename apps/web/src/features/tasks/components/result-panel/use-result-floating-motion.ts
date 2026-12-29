import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { SourceRect } from '../../../../app/shell/slider-panel.js';
import { isModalLayerOpen } from '../../../../shared/attention/modal-layers.js';
import { useMediaLightboxStore } from '../../../../shared/chat/media-lightbox-store.js';
import { useViewerStore } from '../../../../shared/files/viewer-store.js';
import {
  consumeEscape,
  hasOpenPopperLayer,
  isEscapePassthrough,
  queryVisibleDialogs,
} from '../../../../shared/lib/overlay-layers.js';
import { useSurfaceVisible } from '../../../../shared/lib/surface-visibility.js';

const OPEN_MS = 320;
const CLOSE_MS = 200;

/** Прямоугольник левой колонки относительно общей поверхности карточки `[data-task-card-surface]`. */
export interface ColumnBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Проверяет, открыт ли поверх парящей панели модальный слой, просмотрщик или меню `@`. */
export function hasHigherBlockingLayer(): boolean {
  if (
    isModalLayerOpen() ||
    useViewerStore.getState().target ||
    useMediaLightboxStore.getState().request ||
    hasOpenPopperLayer()
  ) {
    return true;
  }
  return (
    queryVisibleDialogs(
      '[data-slot="dialog-content"][data-state="open"], [role="alertdialog"][data-state="open"], [role="listbox"]',
    ).length > 0
  );
}

/** Вычисляет прямоугольник левой колонки относительно `[data-task-card-surface]`. */
function measureColumnBounds(
  surfaceHost: HTMLElement | null,
  columnHost: HTMLElement | null,
): ColumnBounds | null {
  if (!surfaceHost || !columnHost) return null;
  const sRect = surfaceHost.getBoundingClientRect();
  const cRect = columnHost.getBoundingClientRect();
  if (cRect.width <= 0 || cRect.height <= 0) return null;
  return {
    left: cRect.left - sRect.left,
    top: cRect.top - sRect.top,
    width: cRect.width,
    height: cRect.height,
  };
}

/**
 * Хореография и позиционирование парящей панели результатов (#1848):
 * - измерение границ левой колонки внутри `[data-task-card-surface]` через `ResizeObserver`
 *   (переключение `expanded` меняет только CSS-координаты без смены портала и размонтирования);
 * - однократное FLIP-раскрытие из координат кнопки-триггера и безопасное схлопывание с отменой на unmount;
 * - bubble-фаза `Escape` с уважением к модальным диалогам, `@`-меню и просмотрщику файлов.
 */
export function useResultFloatingMotion({
  columnHost,
  surfaceHost,
  sourceRect,
  closePanel,
  onEscape,
}: {
  columnHost: HTMLElement | null;
  surfaceHost: HTMLElement | null;
  sourceRect: SourceRect | null;
  closePanel: () => void;
  onEscape: () => void;
}) {
  const surfaceVisible = useSurfaceVisible();
  const cardRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const closingRef = useRef(false);
  const closeAnimsRef = useRef<Animation[]>([]);
  const sourceRectRef = useRef(sourceRect);
  sourceRectRef.current = sourceRect;
  // Ленивая инициализация даёт точные координаты левой колонки уже на 1-м рендере до запуска FLIP.
  const [colBounds, setColBounds] = useState<ColumnBounds | null>(() =>
    measureColumnBounds(surfaceHost, columnHost),
  );

  useLayoutEffect(() => {
    if (!surfaceHost || !columnHost) {
      setColBounds(null);
      return;
    }
    const measure = () => {
      const next = measureColumnBounds(surfaceHost, columnHost);
      if (next) setColBounds(next);
    };
    measure();
    if (typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver(measure);
    ro.observe(columnHost);
    ro.observe(surfaceHost);
    return () => ro.disconnect();
  }, [surfaceHost, columnHost]);

  const computeFlipTransform = useCallback((): string | null => {
    const el = cardRef.current;
    const rect = sourceRectRef.current;
    if (!el || !rect) return null;
    const dst = el.getBoundingClientRect();
    if (dst.width <= 0 || dst.height <= 0) return null;
    const dx = rect.x + rect.width / 2 - (dst.left + dst.width / 2);
    const dy = rect.y + rect.height / 2 - (dst.top + dst.height / 2);
    const sx = Math.max(0.14, Math.min(1, rect.width / dst.width));
    const sy = Math.max(0.06, Math.min(1, rect.height / dst.height));
    return `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
  }, []);

  useLayoutEffect(() => {
    closingRef.current = false;
    const el = cardRef.current;
    if (!el || typeof el.animate !== 'function') return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;
    const fromTransform = computeFlipTransform();
    const keyframes = fromTransform
      ? [
          { transform: fromTransform, opacity: 0.45 },
          { transform: 'translate(0px, 0px) scale(1, 1)', opacity: 1 },
        ]
      : [
          { transform: 'scale(0.96)', opacity: 0 },
          { transform: 'scale(1)', opacity: 1 },
        ];
    const anim = el.animate(keyframes, {
      duration: OPEN_MS,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    });
    const body = bodyRef.current;
    const bodyAnim =
      body && typeof body.animate === 'function'
        ? body.animate([{ opacity: 0 }, { opacity: 0, offset: 0.3 }, { opacity: 1 }], {
            duration: OPEN_MS,
            easing: 'ease-out',
          })
        : null;
    return () => {
      anim.cancel();
      bodyAnim?.cancel();
    };
  }, [computeFlipTransform]);

  // Отменяем незавершённые анимации закрытия при unmount, чтобы устаревший `onfinish` не закрыл новую панель.
  useEffect(() => {
    return () => {
      for (const anim of closeAnimsRef.current) {
        anim.onfinish = null;
        anim.oncancel = null;
        anim.cancel();
      }
      closeAnimsRef.current = [];
      closingRef.current = false;
    };
  }, []);

  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    const el = cardRef.current;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!el || typeof el.animate !== 'function' || reduced) {
      closePanel();
      return;
    }
    closingRef.current = true;
    const toTransform = computeFlipTransform() ?? 'scale(0.96)';
    const body = bodyRef.current;
    const anims: Animation[] = [];
    if (body && typeof body.animate === 'function') {
      anims.push(
        body.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 90, fill: 'forwards' }),
      );
    }
    const anim = el.animate(
      [
        { transform: 'translate(0px, 0px) scale(1, 1)', opacity: 1 },
        { transform: toTransform, opacity: 0 },
      ],
      { duration: CLOSE_MS, delay: 40, easing: 'cubic-bezier(0.5, 0, 0.9, 0.4)', fill: 'forwards' },
    );
    anims.push(anim);
    closeAnimsRef.current = anims;
    anim.onfinish = () => {
      closingRef.current = false;
      closeAnimsRef.current = [];
      closePanel();
    };
    anim.oncancel = () => {
      closingRef.current = false;
    };
  }, [closePanel, computeFlipTransform]);

  // Bubble-фаза Escape по канону `VaultWindow`: молчит, когда карточка под верхним SliderPanel (dormant).
  useEffect(() => {
    if (!surfaceVisible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || (event.defaultPrevented && !isEscapePassthrough(event))) return;
      if (hasHigherBlockingLayer()) return;
      consumeEscape(event);
      event.preventDefault();
      onEscape();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onEscape, surfaceVisible]);

  return { cardRef, bodyRef, colBounds, requestClose };
}
