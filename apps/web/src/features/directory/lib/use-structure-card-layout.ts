import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** Поля карточки, у которых число строк должно быть общим на всё дерево. */
type FieldKey = 'name' | 'head-name' | 'position' | 'deputy';

const FIELD_KEYS: readonly FieldKey[] = ['name', 'head-name', 'position', 'deputy'];

/** Запасной габарит до первого замера (и для standalone-тестов): тот же,
 *  что прежний `STRUCTURE_CARD_HEIGHT` при `--ui-scale: 1.25`. */
const FALLBACK_CARD_HEIGHT = 269;

interface CardLayout {
  /** Максимальная естественная высота поля по всем видимым карточкам, px. */
  fieldHeights: Record<FieldKey, number>;
  /** Точная высота самой заполненной карточки, px; одна на все. */
  cardHeight: number;
}

export interface StructureCardLayout {
  cardHeight: number | null;
  cssVars: Record<string, string>;
}

/**
 * Глобальная сетка строк карточек структуры (#1287): если хотя бы у одной
 * карточки название/имя/должность/зам занимает две строки, все карточки
 * резервируют ту же высоту этого поля. Затем измеряется самая заполненная
 * карточка — её фактическая высота становится общей, без произвольного
 * запаса снизу.
 *
 * Замер идёт в layout-эффекте до отрисовки: сначала поля рендерятся без
 * min-height, снимаются естественные высоты, затем применяются глобальные
 * min-height и измеряется карточка. Данные/раскрытие изменились — цикл
 * повторяется; на экране промежуточных состояний нет.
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
  useEffect(() => {
    if (typeof document === 'undefined' || !document.fonts) return;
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
        // Сбрасываем min-height и общую высоту: следующий рендер даст
        // естественные размеры полей для нового замера.
        setLayout(null);
        return;
      }
    }

    if (layout === null) {
      const fieldHeights: Record<FieldKey, number> = {
        name: 0,
        'head-name': 0,
        position: 0,
        deputy: 0,
      };
      for (const element of root.querySelectorAll<HTMLElement>('[data-structure-field]')) {
        const key = element.dataset.structureField as FieldKey | undefined;
        if (!key || !FIELD_KEYS.includes(key)) continue;
        if (!element.textContent?.trim()) continue;
        fieldHeights[key] = Math.max(fieldHeights[key], element.clientHeight);
      }
      // Имя и имя руководителя есть всегда; должность/зам могут отсутствовать
      // во всех карточках — тогда поле не резервируется.
      fieldHeights.name = Math.max(fieldHeights.name, 0);
      fieldHeights['head-name'] = Math.max(fieldHeights['head-name'], 0);
      setLayout({ fieldHeights, cardHeight: 0 });
      return;
    }

    if (layout.cardHeight === 0) {
      // offsetHeight — layout-px карточки, не зависит от transform: scale
      // полотна (getBoundingClientRect вернул бы экранные px и при зуме
      // высота уехала бы вместе с деревом, #1287).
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

  const cssVars: Record<string, string> = {
    '--structure-name-min-h': `${layout?.fieldHeights.name ?? 0}px`,
    '--structure-head-name-min-h': `${layout?.fieldHeights['head-name'] ?? 0}px`,
    '--structure-position-min-h': `${layout?.fieldHeights.position ?? 0}px`,
    '--structure-deputy-min-h': `${layout?.fieldHeights.deputy ?? 0}px`,
  };

  return {
    cardHeight: layout?.cardHeight && layout.cardHeight > 0 ? layout.cardHeight : null,
    cssVars,
  };
}
