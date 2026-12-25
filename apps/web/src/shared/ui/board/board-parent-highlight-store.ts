/**
 * Чистый store и геометрический детектор видимости родительской карточки
 * для связи «Подзадача → Родитель» на канбан-доске (#1901).
 * Вынесены отдельно от React-провайдера, чтобы каждый файл укладывался в лимит ≤ 300 строк (I5).
 */

/** Минимальная доля видимости карточки родителя по вертикали и горизонтали. */
const MIN_VISIBLE_RATIO = 0.4;

/** Состояние активной подсветки связи «Подзадача → Родитель» на канбане. */
export interface ActiveBoardParentHighlight {
  parentId: string;
  childId: string;
}

/** Роль конкретной карточки в текущей подсветке связи «Подзадача → Родитель». */
export type BoardCardHighlightRole = 'parent' | 'child' | null;

/** Внешний store для `useSyncExternalStore`: не пересоздаёт React Context и не пробивает `React.memo`. */
export interface BoardHighlightStore {
  subscribe: (listener: () => void) => () => void;
  getActive: () => ActiveBoardParentHighlight | null;
  setActive: (next: ActiveBoardParentHighlight | null) => void;
}

/** Создаёт внешний store подсветки с колбэком императивного переключения `data-board-parent-highlight`. */
export function createBoardHighlightStore(
  onActiveChange: (active: ActiveBoardParentHighlight | null) => void,
): BoardHighlightStore {
  let current: ActiveBoardParentHighlight | null = null;
  const listeners = new Set<() => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getActive() {
      return current;
    },
    setActive(next) {
      if (
        current === next ||
        (current !== null &&
          next !== null &&
          current.parentId === next.parentId &&
          current.childId === next.childId)
      ) {
        return;
      }
      current = next;
      onActiveChange(next);
      for (const listener of listeners) listener();
    },
  };
}

/** Экранирует значение для CSS-селектора атрибута (с безопасным фолбэком в jsdom). */
function escapeAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

/** Возвращает долю пересечения одномерного отрезка `[aStart, aEnd]` с контейнером `[bStart, bEnd]`. */
function visibleRatio(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  const size = aEnd - aStart;
  if (size <= 0) return 0;
  const overlap = Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
  return overlap / size;
}

/**
 * Ищет карточку родителя строго внутри корня собственной доски (`root`) и проверяет,
 * что она реально видна в зоне экрана (не скрыта вертикальным скроллом колонки,
 * горизонтальным скроллом доски `[data-board-scroller]` и границами окна).
 */
export function findVisibleParentInRoot(
  root: HTMLElement | null,
  parentId: string,
): HTMLElement | null {
  if (!root) return null;
  const el = root.querySelector<HTMLElement>(`[data-board-card-id="${escapeAttrValue(parentId)}"]`);
  if (!el) return null;

  const cardRect = el.getBoundingClientRect();
  if (cardRect.height === 0 || cardRect.width === 0) return null;

  const colScroller = el.closest<HTMLElement>('[data-board-col-scroll]');
  if (colScroller) {
    const colRect = colScroller.getBoundingClientRect();
    if (
      visibleRatio(cardRect.top, cardRect.bottom, colRect.top, colRect.bottom) < MIN_VISIBLE_RATIO
    ) {
      return null;
    }
  }

  const boardScroller = el.closest<HTMLElement>('[data-board-scroller]');
  if (boardScroller) {
    const boardRect = boardScroller.getBoundingClientRect();
    if (
      visibleRatio(cardRect.left, cardRect.right, boardRect.left, boardRect.right) <
      MIN_VISIBLE_RATIO
    ) {
      return null;
    }
  }

  if (typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0) {
    const inViewportX =
      visibleRatio(cardRect.left, cardRect.right, 0, window.innerWidth) >= MIN_VISIBLE_RATIO;
    const inViewportY =
      visibleRatio(cardRect.top, cardRect.bottom, 0, window.innerHeight) >= MIN_VISIBLE_RATIO;
    if (!inViewportX || !inViewportY) return null;
  }

  return el;
}
