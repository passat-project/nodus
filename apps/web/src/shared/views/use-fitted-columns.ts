import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { VIEW_FIELD_MAX_WIDTH } from '@nodus/contracts';

import { COLUMN_BREATHING, measureColumnContents } from './column-content.js';
import { fitColumnWidths } from './fit-columns.js';
import type { FieldDef, ViewField } from './use-view-fields.js';
import { uiPx } from '../ui/ui-scale.js';

/** Зазор сетки строки (`gap-3`) и боковые отступы строки (`px-4`), px. */
const GRID_GAP = uiPx(12);
const ROW_PADDING_X = uiPx(16) * 2;

/** Максимальная ширина системного/кастомного вертикального скроллбара, px:
 *  если `clientWidth` контейнера изменился в этих пределах (после drag,
 *  двойного клика или стрелок клавиатуры), это появился/исчез скроллбар —
 *  соседние колонки не пересчитываем. */
const SCROLLBAR_TOLERANCE_PX = 20;

interface FittedSnapshot {
  widths: Record<string, number>;
  /** Исходные ручные ширины на момент последнего авто-пересчёта (для `#1151`). */
  lockedBases: Record<string, number>;
  /** Отметки ручных правок (`manualEdits`) на момент последнего авто-пересчёта. */
  editMarks: Record<string, number>;
}

interface FitTrigger {
  visibleIdsKey: string;
  zoneWidth: number;
  hasRows: boolean;
  fontsSettled: boolean;
  hasActions: boolean;
  fixedTracksPx: number;
  fixedTracksCount: number;
  viewKey: string | undefined;
  widthSet: ReadonlySet<string>;
}

const EMPTY_SNAPSHOT: FittedSnapshot = { widths: {}, lockedBases: {}, editMarks: {} };

/**
 * Ширины колонок журнала по содержимому и на всю рабочую зону (#937, #1490).
 *
 * Авто-раскладка (`fitColumnWidths`) пересчитывается ТОЛЬКО при смене набора
 * видимых колонок (скрыли/показали в шестерёнке), смене ширины рабочей зоны
 * (вне активного drag ресайзера и сверх порога скроллбара `SCROLLBAR_TOLERANCE_PX`),
 * загрузке шрифтов, появлении первых строк, смене `viewKey` или сбросе настроек
 * (удалении ключей из `widthSet`). При изменении только геометрии (`zoneWidth`,
 * `fixedTracksPx`, `hasActions`, сброс) переиспользуется кэш DOM-замеров
 * содержимого без повторного `max-content`-прохода по ячейкам.
 *
 * Ручное изменение ширины одной колонки (drag ручкой, двойной клик, стрелки)
 * НИКОГДА не пересчитывает и не сдвигает остальные колонки: меняется только
 * выбранная колонка, а остальные сохраняют свои текущие ширины.
 */
export function useFittedColumnWidths<T extends FieldDef>({
  containerRef,
  fields,
  widthSet,
  fixedTracksPx,
  fixedTracksCount,
  hasActions = false,
  hasRows,
  isResizing = false,
  viewKey,
  manualEdits,
}: {
  containerRef: RefObject<HTMLElement | null>;
  /** Видимые поля реестра (в их порядке): ширина и пределы — оттуда. */
  fields: readonly ViewField<T>[];
  /** Id полей с шириной, заданной человеком (`prefs.width` пресета вида). */
  widthSet: ReadonlySet<string>;
  /** Сумма служебных треков слева от колонок (ведущая, граф), px. */
  fixedTracksPx: number;
  /** Сколько этих служебных треков — для счёта зазоров сетки. */
  fixedTracksCount: number;
  /** Есть трек действий справа (`auto`): его ширину вычитаем из зоны. */
  hasActions?: boolean;
  /** В журнале есть строки: мерить содержимое есть по чему. */
  hasRows: boolean;
  /** Идёт активное перетаскивание ручки ширины: игнорируем `ResizeObserver` во время drag. */
  isResizing?: boolean;
  /** Ключ представления: при смене таблицы/реестра на том же компоненте делаем свежий замер. */
  viewKey?: string;
  /** Монотонные метки ручных правок колонок после авто-раскладки (в т.ч. для `flex: true`). */
  manualEdits?: Readonly<Record<string, number>>;
}): Record<string, number> {
  const [snapshot, setSnapshot] = useState<FittedSnapshot>(EMPTY_SNAPSHOT);
  const [zoneWidth, setZoneWidth] = useState(0);
  const [fontsSettled, setFontsSettled] = useState(false);

  const isResizingRef = useRef(isResizing);
  const zoneWidthRef = useRef(0);
  const prevTriggerRef = useRef<FitTrigger | null>(null);
  const contentCacheRef = useRef<Record<string, number> | null>(null);

  // Синхронизируем флаг drag и после его завершения проверяем, не сменилась ли
  // ширина окна (игнорируя сдвиг от появления/исчезновения скроллбара ≤ 20px).
  useLayoutEffect(() => {
    const wasResizing = isResizingRef.current;
    isResizingRef.current = isResizing;
    if (wasResizing && !isResizing) {
      const container = containerRef.current;
      if (!container) return;
      const actual = container.clientWidth;
      if (Math.abs(actual - zoneWidthRef.current) > SCROLLBAR_TOLERANCE_PX) {
        zoneWidthRef.current = actual;
        setZoneWidth(actual);
      }
    }
  }, [isResizing, containerRef]);

  // Ширина рабочей зоны: окно, рейка, панели карточки меняют её на лету.
  // Мелкие сдвиги ≤ 20px (появление/исчезновение вертикального скроллбара
  // после dblclick, клавиатуры или быстрого pointerup) игнорируем.
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const syncZone = () => {
      if (isResizingRef.current) return;
      const next = container.clientWidth;
      if (
        zoneWidthRef.current > 0 &&
        Math.abs(next - zoneWidthRef.current) <= SCROLLBAR_TOLERANCE_PX
      ) {
        return;
      }
      zoneWidthRef.current = next;
      setZoneWidth(next);
    };
    syncZone();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncZone);
    observer.observe(container);
    return () => observer.disconnect();
  }, [containerRef, hasRows]);

  // Метрики подменного шрифта отличаются от скачанного — пересчёт один раз.
  useLayoutEffect(() => {
    if (fontsSettled) return;
    const fonts = typeof document === 'undefined' ? undefined : document.fonts;
    if (!fonts) return;
    let alive = true;
    void fonts.ready.then(() => {
      if (alive) setFontsSettled(true);
    });
    return () => {
      alive = false;
    };
  }, [fontsSettled]);

  const columns = useMemo(
    () =>
      fields.map((field) => {
        const autoMax = uiPx(field.maxWidth ?? 640);
        return {
          id: field.id,
          locked: widthSet.has(field.id),
          flex: field.flex ?? false,
          base: field.width ?? uiPx(field.defaultWidth ?? 120),
          min: uiPx(field.minWidth ?? 48),
          max: autoMax,
          // Ручной ресайз и автоподбор двойным кликом не ограничены авто-пределом
          // `maxWidth`: таблица уходит в штатный горизонтальный скролл (#1764).
          manualMax: Math.max(autoMax, VIEW_FIELD_MAX_WIDTH),
        };
      }),
    [fields, widthSet],
  );

  // Отсортированный набор id видимых колонок: перестановка порядка колонок
  // (drag-reorder) не меняет состав и не вызывает лишний пересчёт ширин.
  const visibleIdsKey = useMemo(
    () =>
      fields
        .map((field) => field.id)
        .sort()
        .join('\0'),
    [fields],
  );

  // Актуальные колонки и метки ручных правок для чтения внутри эффекта без лишних deps.
  const columnsRef = useRef(columns);
  columnsRef.current = columns;
  const manualEditsRef = useRef(manualEdits);
  manualEditsRef.current = manualEdits;

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || !hasRows) {
      prevTriggerRef.current = null;
      contentCacheRef.current = null;
      return;
    }
    if (zoneWidth === 0) return;

    const prev = prevTriggerRef.current;
    // Сброс настроек вида: хотя бы одна ранее залоченная колонка перестала быть в `widthSet`.
    const unlocked = prev !== null && [...prev.widthSet].some((id) => !widthSet.has(id));
    // Контентный триггер: требуется свежий DOM-замер естественных ширин содержимого.
    const contentChanged =
      prev === null ||
      contentCacheRef.current === null ||
      prev.visibleIdsKey !== visibleIdsKey ||
      prev.hasRows !== hasRows ||
      prev.fontsSettled !== fontsSettled ||
      prev.viewKey !== viewKey;
    // Геометрический триггер: достаточно пересчитать чистый `fitColumnWidths` по кэшу.
    const geometryChanged =
      prev !== null &&
      (prev.zoneWidth !== zoneWidth ||
        prev.hasActions !== hasActions ||
        prev.fixedTracksPx !== fixedTracksPx ||
        prev.fixedTracksCount !== fixedTracksCount);

    if (!contentChanged && !geometryChanged && !unlocked) {
      prevTriggerRef.current = { ...prev, widthSet };
      return;
    }

    // Читаем `actionsPx` ДО `measureColumnContents`, чтобы не провоцировать
    // второй синхронный forced layout после отката инлайн-стилей в `finally`.
    const actionsPx = hasActions
      ? (container.querySelector<HTMLElement>('[data-actions-cell]')?.offsetWidth ?? 0)
      : 0;

    let content = contentCacheRef.current;
    if (contentChanged || content === null) {
      content = measureColumnContents(container);
      if (!content) return;
      contentCacheRef.current = content;
    }

    prevTriggerRef.current = {
      visibleIdsKey,
      zoneWidth,
      hasRows,
      fontsSettled,
      hasActions,
      fixedTracksPx,
      fixedTracksCount,
      viewKey,
      widthSet,
    };

    const currentColumns = columnsRef.current;
    const currentManualEdits = manualEditsRef.current ?? {};
    const tracks = fixedTracksCount + currentColumns.length + (hasActions ? 1 : 0);
    const available =
      zoneWidth - ROW_PADDING_X - Math.max(0, tracks - 1) * GRID_GAP - fixedTracksPx - actionsPx;
    const nextWidths = fitColumnWidths(
      currentColumns.map((column) => ({ ...column, content: content[column.id] ?? 0 })),
      available,
      COLUMN_BREATHING,
    );
    const nextLockedBases: Record<string, number> = {};
    const nextEditMarks: Record<string, number> = {};
    for (const column of currentColumns) {
      if (column.locked) nextLockedBases[column.id] = column.base;
      const mark = currentManualEdits[column.id];
      if (mark !== undefined) nextEditMarks[column.id] = mark;
    }
    setSnapshot((prevSnap) =>
      sameWidths(prevSnap.widths, nextWidths) &&
      sameWidths(prevSnap.lockedBases, nextLockedBases) &&
      sameWidths(prevSnap.editMarks, nextEditMarks)
        ? prevSnap
        : { widths: nextWidths, lockedBases: nextLockedBases, editMarks: nextEditMarks },
    );
  }, [
    visibleIdsKey,
    zoneWidth,
    hasRows,
    fontsSettled,
    hasActions,
    fixedTracksPx,
    fixedTracksCount,
    viewKey,
    widthSet,
    containerRef,
  ]);

  // Поверх последнего авто-снапшота подставляем точечно только ручные правки
  // ширины: соседние колонки гарантированно остаются со своими прежними ширинами.
  return useMemo(() => {
    if (Object.keys(snapshot.widths).length === 0) return snapshot.widths;
    let changed = false;
    const next: Record<string, number> = {};
    for (const column of columns) {
      const fitted = snapshot.widths[column.id];
      const editedAfterFit =
        manualEdits !== undefined &&
        (manualEdits[column.id] ?? 0) > (snapshot.editMarks[column.id] ?? 0);
      const manuallyEdited =
        column.locked &&
        (editedAfterFit ||
          snapshot.lockedBases[column.id] === undefined ||
          snapshot.lockedBases[column.id] !== column.base);
      if (manuallyEdited) {
        const clamped = Math.round(Math.min(column.manualMax, Math.max(column.min, column.base)));
        next[column.id] = clamped;
        if (clamped !== fitted) changed = true;
      } else if (fitted !== undefined) {
        next[column.id] = fitted;
      }
    }
    return changed || Object.keys(next).length !== Object.keys(snapshot.widths).length
      ? next
      : snapshot.widths;
  }, [snapshot, columns, manualEdits]);
}

/** Сравнение раскладок без лишнего setState (иначе — ре-рендер таблицы). */
function sameWidths(a: Record<string, number>, b: Record<string, number>): boolean {
  const keys = Object.keys(b);
  if (Object.keys(a).length !== keys.length) return false;
  return keys.every((key) => a[key] === b[key]);
}
