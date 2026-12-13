import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { DepartmentNode } from '@nodus/contracts';

import type { DepartmentCardStats } from './department-card-stats.js';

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
  /** Идёт одноразовый замер по всем узлам дерева (включая свёрнутые, #1483). */
  measuring: boolean;
  cssVars: Record<string, string>;
}

/**
 * Детерминированная контентная сигнатура дерева карточек (#1483): зависит
 * только от текстов и счётчиков, влияющих на высоту карточек, и НЕ зависит от
 * `sortOrder`, `layoutColumn` и ссылочного равенства `roots`/`statsById`.
 * Благодаря этому перетаскивание и фоновый рефетч без изменения текстов не
 * сбрасывают замер и не вызывают лишний 3-фазный reflow.
 */
function buildCardLayoutSignature(roots: unknown, statsById: unknown): string | null {
  if (!Array.isArray(roots)) return null;
  const statsMap =
    statsById instanceof Map ? (statsById as ReadonlyMap<string, DepartmentCardStats>) : null;
  const entries: string[] = [];
  const walk = (nodes: readonly unknown[]) => {
    for (const raw of nodes) {
      if (!raw || typeof raw !== 'object' || !('id' in raw) || !('name' in raw)) continue;
      const node = raw as DepartmentNode;
      const stats = statsMap?.get(node.id);
      const headName = stats?.head?.name ?? '';
      const headPos = stats?.head?.positionName ?? '';
      const firstDeputy = stats?.deputies[0]?.displayName ?? '';
      entries.push(
        `${node.id}\t${node.name}\t${node.children?.length ?? 0}\t${headName}\t${headPos}\t${stats?.teamCount ?? 0}\t${stats?.subordinates.length ?? 0}\t${stats?.deputies.length ?? 0}\t${firstDeputy}`,
      );
      if (Array.isArray(node.children) && node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(roots);
  entries.sort();
  return entries.join('\n');
}

/**
 * Глобальная сетка карточек структуры (#1287, #1483).
 *
 * Владелец 09.12.2026: название подразделения — общее: если у одной карточки
 * оно занимает две строки, у всех резервируется вторая (у коротких пустая).
 * Имя, должность и заместитель — до двух строк, без глобальных резервов: если
 * имя и должность влезли в одну строку, между ними нет пустой строки — блок
 * центрируется у аватара.
 *
 * #1483: замер выполняется один раз по ВСЕМ узлам дерева (включая свёрнутые
 * через скрытый измеритель `data-structure-measure-probe`) и НЕ зависит от
 * `expandedIds`, `sortOrder` и `layoutColumn`, поэтому раскрытие/сворачивание
 * аккордеонов и перетаскивание не меняют высоту карточки компании.
 */
export function useStructureCardLayout(
  rootRef: RefObject<HTMLDivElement | null>,
  deps: {
    roots: unknown;
    statsById: unknown;
  },
): StructureCardLayout {
  const [layout, setLayout] = useState<CardLayout | null>(null);
  const { roots, statsById } = deps;
  const signature = useMemo(() => buildCardLayoutSignature(roots, statsById), [roots, statsById]);
  const previousDeps = useRef<{
    signature: string | null;
    roots: unknown;
    statsById: unknown;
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
      signature !== null
        ? previousDeps.current?.signature !== signature
        : previousDeps.current?.roots !== roots || previousDeps.current?.statsById !== statsById;

    if (depsChanged) {
      previousDeps.current = { signature, roots, statsById };
      if (layout !== null) {
        setLayout(null);
        return;
      }
    }

    // Если смонтирован скрытый измеритель всех узлов дерева — меряем по нему,
    // чтобы свёрнутые ветки с длинными названиями учитывались сразу (#1483).
    const scope = root.querySelector<HTMLElement>('[data-structure-measure-probe]') ?? root;

    if (layout === null) {
      let titleHeight = 0;
      for (const element of scope.querySelectorAll<HTMLElement>('[data-structure-field="name"]')) {
        if (!element.textContent?.trim()) continue;
        titleHeight = Math.max(titleHeight, element.clientHeight);
      }
      setLayout({ titleHeight, headHeight: null, cardHeight: 0 });
      return;
    }

    if (layout.headHeight === null) {
      let headHeight = 0;
      for (const element of scope.querySelectorAll<HTMLElement>('[data-structure-field="head"]')) {
        if (!element.textContent?.trim()) continue;
        headHeight = Math.max(headHeight, element.clientHeight);
      }
      setLayout({ ...layout, headHeight });
      return;
    }

    if (layout.cardHeight === 0) {
      // offsetHeight — layout-px карточки, не зависит от transform: scale
      // полотна (getBoundingClientRect вернул бы экранные px, #1287).
      const heights = Array.from(scope.querySelectorAll<HTMLElement>('[data-tree-node]')).map(
        (card) => card.offsetHeight,
      );
      const maxHeight = Math.max(0, ...heights);
      setLayout({
        ...layout,
        cardHeight: maxHeight > 0 ? Math.ceil(maxHeight) : FALLBACK_CARD_HEIGHT,
      });
    }
  }, [signature, roots, statsById, layout, rootRef]);

  const cardHeight = layout?.cardHeight && layout.cardHeight > 0 ? layout.cardHeight : null;

  return {
    cardHeight,
    measuring: cardHeight === null,
    cssVars: {
      '--structure-name-min-h': `${layout?.titleHeight ?? 0}px`,
      '--structure-head-min-h': `${layout?.headHeight ?? 0}px`,
    },
  };
}
