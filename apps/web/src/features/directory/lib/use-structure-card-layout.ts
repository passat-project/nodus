import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** Запасной габарит до первого замера (пустое дерево/скелетон/standalone-тесты);
 *  живая высота измеряется по самой заполненной карточке. */
const FALLBACK_CARD_HEIGHT = 269;

interface CardLayout {
  /** Максимальная естественная высота названия подразделения, px. */
  titleHeight: number;
  /** Максимальная естественная высота блока «ФИО + должность», px; `null` — не замерена. */
  headHeight: number | null;
  /** Точная высота самой заполненной карточки, px; одна на все. */
  cardHeight: number;
}

export interface StructureCardLayout {
  cardHeight: number | null;
  cssVars: Record<string, string>;
}

/**
 * Глобальная сетка карточек структуры (#1287).
 *
 * Владелец 09.12.2026: название подразделения — общее: если у одной карточки
 * оно занимает две строки, у всех резервируется вторая (у коротких пустая).
 * Имя, должность и заместитель — до двух строк, без глобальных резервов: если
 * имя и должность влезли в одну строку, между ними нет пустой строки — блок
 * центрируется у аватара.
 *
 * Высота — точная, по самой заполненной карточке, без произвольного запаса
 * снизу: `offsetHeight`, не масштабированный `getBoundingClientRect` (зум,
 * #1287). Зона руководителя глобальная: блок «ФИО + должность» центрируется
 * в максимальной высоте по всем карточкам, поэтому аватарки, статистика и
 * футер у соседей стоят на одних линиях. Три фазы до отрисовки: максимум
 * названия → максимум зоны руководителя → высота карточки.
 */
export function useStructureCardLayout(
  rootRef: RefObject<HTMLDivElement | null>,
  deps: {
    roots: unknown;
    statsById: unknown;
    expandedIds: unknown;
  },
): StructureCardLayout {
  const [layout, setLayout] = useState<CardLayout | null>(null);
  const { roots, statsById, expandedIds } = deps;
  const previousDeps = useRef<{
    roots: unknown;
    statsById: unknown;
    expandedIds: unknown;
  } | null>(null);

  // Шрифт мог догрузиться после первого замера — пересчитываем строки.
  // Если шрифты уже загружены, повторный сброс в null не нужен (иначе
  // каждый маунт вызывал бы лишний 3-фазный перемер).
  useEffect(() => {
    if (typeof document === 'undefined' || !document.fonts) return;
    if (document.fonts.status === 'loaded') return;
    let cancelled = false;
    void document.fonts.ready.then(() => {
      if (!cancelled) setLayout(null);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const depsChanged =
      previousDeps.current?.roots !== roots ||
      previousDeps.current?.statsById !== statsById ||
      previousDeps.current?.expandedIds !== expandedIds;

    if (depsChanged) {
      previousDeps.current = { roots, statsById, expandedIds };
      if (layout !== null) {
        setLayout(null);
        return;
      }
    }

    if (layout === null) {
      let titleHeight = 0;
      for (const element of root.querySelectorAll<HTMLElement>('[data-structure-field="name"]')) {
        if (!element.textContent?.trim()) continue;
        titleHeight = Math.max(titleHeight, element.clientHeight);
      }
      setLayout({ titleHeight, headHeight: null, cardHeight: 0 });
      return;
    }

    if (layout.headHeight === null) {
      let headHeight = 0;
      for (const element of root.querySelectorAll<HTMLElement>('[data-structure-field="head"]')) {
        if (!element.textContent?.trim()) continue;
        headHeight = Math.max(headHeight, element.clientHeight);
      }
      setLayout({ ...layout, headHeight });
      return;
    }

    if (layout.cardHeight === 0) {
      // offsetHeight — layout-px карточки, не зависит от transform: scale
      // полотна (getBoundingClientRect вернул бы экранные px, #1287).
      const heights = Array.from(root.querySelectorAll<HTMLElement>('[data-tree-node]')).map(
        (card) => card.offsetHeight,
      );
      const maxHeight = Math.max(0, ...heights);
      setLayout({
        ...layout,
        cardHeight: maxHeight > 0 ? Math.ceil(maxHeight) : FALLBACK_CARD_HEIGHT,
      });
    }
  }, [roots, statsById, expandedIds, layout, rootRef]);

  return {
    cardHeight: layout?.cardHeight && layout.cardHeight > 0 ? layout.cardHeight : null,
    cssVars: {
      '--structure-name-min-h': `${layout?.titleHeight ?? 0}px`,
      '--structure-head-min-h': `${layout?.headHeight ?? 0}px`,
    },
  };
}
