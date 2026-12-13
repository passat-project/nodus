import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

import { INITIAL_VIEW, panBy, wheelZoomAt, type CanvasView } from './canvas-view.js';

/** Порог сдвига (экранные px), после которого нажатие на карточке переходит в панораму (#1483). */
const CARD_PAN_THRESHOLD_PX = 5;

/** Контролы внутри или вне карточки, которые никогда не начинают панораму полотна. */
const ALWAYS_EXCLUDE = '[data-drag-handle],[data-plus],a,input,textarea,select,label';

/** Проверяет, принадлежит ли цель интерактивному контролу, с которого панорама запрещена. */
function isPanExcluded(target: HTMLElement | null): boolean {
  if (!target) return false;
  if (target.closest(ALWAYS_EXCLUDE)) return true;
  // Кнопки управления вне карточек («Найти меня», масштаб) — собственные контролы.
  if (target.closest('button') && !target.closest('[data-tree-node]')) return true;
  return false;
}

/**
 * Снять фокус с полей ВНЕ канваса (поиск структуры в шапке): жест по полотну —
 * это работа с канвасом, а `preventDefault` ниже иначе оставляет фокус в поле и
 * оно висит «активным» с открытой выпадашкой (вердикт 17.11.2026).
 */
function blurOutside(viewport: HTMLElement): void {
  const active = document.activeElement as HTMLElement | null;
  if (!active || active === document.body) return;
  if (viewport.contains(active)) return;
  active.blur();
}

/**
 * Жесты канваса структуры (#768, #1483): Ctrl/⌘+колесо — зум к курсору (пинч
 * тачпада = ctrl+wheel), колесо без Ctrl — панорама, зажатая ЛКМ по пустому месту
 * или по карточке (после сдвига > 5 px, чтобы обычный клик выбирал отдел, а ручка
 * `⋮⋮` оставалась за drag-and-drop) — перетаскивание полотна.
 */
export function useCanvasView(viewportRef: RefObject<HTMLDivElement | null>) {
  const [view, setView] = useState<CanvasView>(INITIAL_VIEW);
  const [panning, setPanning] = useState(false);
  const drag = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    view: CanvasView;
    active: boolean;
  } | null>(null);
  /** Подавляет ложный click по карточке сразу после завершения её панорамирования. */
  const suppressClickRef = useRef(false);
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  useEffect(() => {
    const node = viewportRef.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      const rect = node.getBoundingClientRect();
      const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      event.preventDefault();
      // Колесо по полотну — тоже работа с канвасом: поле поиска в шапке
      // перестаёт быть «активным» (вердикт 17.11.2026).
      blurOutside(node);
      if (event.ctrlKey || event.metaKey) {
        setView((current) => wheelZoomAt(current, event.deltaY, point));
        return;
      }
      setView((current) => panBy(current, -event.deltaX, -event.deltaY));
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [viewportRef]);

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    // События из порталов Radix (меню «⋯» панели, диалоги, поповеры) React
    // всплывает по ДЕРЕВУ КОМПОНЕНТОВ — они приходят сюда, хотя в DOM живут в
    // body. Без этой проверки pointerdown на пункте меню начинал панораму и
    // забирал pointer capture: пункт не получал click, полотно ехало (#768).
    if (target && !event.currentTarget.contains(target)) return;
    if (isPanExcluded(target)) return;

    const startedOnCard = Boolean(target?.closest('[data-tree-node]'));
    suppressClickRef.current = false;

    if (startedOnCard) {
      // На карточке панорама включается только после порога CARD_PAN_THRESHOLD_PX,
      // чтобы обычный короткий клик выбирал/раскрывал отдел без помех (#1483).
      drag.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        view: viewRef.current,
        active: false,
      };
      return;
    }

    // Работа с полотном снимает фокус с полей шапки (поиск структуры): ниже
    // preventDefault оставляет фокус там, где он был, и поле висело «активным»
    // после клика/панорамы по канвасу (вердикт 17.11.2026).
    blurOutside(event.currentTarget);
    // Панорама не должна выделять текст карточек, через которые тянем полотно.
    event.preventDefault();
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      view: viewRef.current,
      active: true,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setPanning(true);
  }, []);

  const onPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    if (!state.active) {
      if (Math.hypot(dx, dy) < CARD_PAN_THRESHOLD_PX) return;
      state.active = true;
      suppressClickRef.current = true;
      blurOutside(event.currentTarget);
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // Синтетические события в jsdom без активного pointerId.
      }
      setPanning(true);
    }
    setView(panBy(state.view, dx, dy));
  }, []);

  const endPan = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const wasActive = state.active;
    drag.current = null;
    if (wasActive) {
      setPanning(false);
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      }
      // Сбрасываем флаг подавления click после текущей очереди событий, если
      // браузер не сгенерировал синтетический click после pointer capture.
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    }
  }, []);

  const onClickCapture = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (!suppressClickRef.current) return;
    suppressClickRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  return {
    view,
    setView,
    panning,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: endPan,
      onPointerCancel: endPan,
      onClickCapture,
    },
  };
}
