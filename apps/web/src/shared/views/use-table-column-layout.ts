import { useCallback, useMemo, useRef, useState, type RefObject } from 'react';

import { useAutoFitColumn } from './use-autofit-column.js';
import { useFittedColumnWidths } from './use-fitted-columns.js';
import type { FieldDef, ViewField } from './use-view-fields.js';
import { uiPx } from '../ui/ui-scale.js';

/** Зазор сетки строки (`gap-3`), поля (`px-4`) и страховочный отступ от дробного scale, px. */
const GRID_GAP = uiPx(12);
const ROW_PADDING_X = uiPx(16) * 2;
const VIEWPORT_SAFETY_PX = 4;

/**
 * Ограничивает новую ширину ОДНОЙ колонки `fieldId` свободным местом видимой области:
 * - соседние колонки (в т.ч. гибкая слева) НЕ меняются — ручка едет 1:1 за курсором;
 * - таблица упирается в правый край контейнера и не выталкивает правые колонки/ручки
 *   за границу экрана (с запасом `VIEWPORT_SAFETY_PX`, чтобы крайняя буква/цифра не обрезалась);
 * - в jsdom (`clientWidth === 0`) ограничение отключается для совместимости тестов.
 */
function clampWidthToViewport<T extends FieldDef>(
  fieldId: string,
  rawWidth: number,
  baseFields: readonly ViewField<T>[],
  container: HTMLElement | null,
  fixedTracksPx: number,
  fixedTracksCount: number,
  hasActions: boolean,
): number {
  const target = baseFields.find((f) => f.id === fieldId);
  if (!target) return Math.round(rawWidth);

  const fieldMin = uiPx(target.minWidth ?? 48);
  const fieldMax = uiPx(target.maxWidth ?? 640);
  const clamped = Math.round(Math.min(fieldMax, Math.max(fieldMin, rawWidth)));
  const containerWidth = container?.clientWidth ?? 0;
  if (containerWidth <= 0) return clamped;

  const totalTracks = fixedTracksCount + baseFields.length + (hasActions ? 1 : 0);
  const gapsPx = Math.max(0, totalTracks - 1) * GRID_GAP;
  let actionsPx = 0;
  if (hasActions && container) {
    const actionsCell = container.querySelector<HTMLElement>('[data-actions-cell]');
    actionsPx = actionsCell ? Math.ceil(actionsCell.getBoundingClientRect().width) : 0;
  }

  let othersPx = 0;
  for (const f of baseFields) {
    if (f.id === fieldId) continue;
    othersPx += f.width ?? uiPx(f.defaultWidth ?? 120);
  }

  const room = Math.floor(
    containerWidth -
      ROW_PADDING_X -
      fixedTracksPx -
      gapsPx -
      actionsPx -
      othersPx -
      VIEWPORT_SAFETY_PX,
  );
  const curW = target.width ?? uiPx(target.defaultWidth ?? 120);
  // Не позволяем расширять колонку сверх свободного места экрана (сжимать влево — всегда до fieldMin).
  const cap =
    room >= fieldMin ? Math.min(fieldMax, room) : Math.min(fieldMax, Math.max(fieldMin, curW));
  return Math.round(Math.min(cap, Math.max(fieldMin, clamped)));
}

/**
 * Единая машина раскладки, ручного ресайза и Excel-автоподбора колонок
 * для всех таблиц портала (`DataTable`, `TaskList`, `StructureTab`, #1490).
 *
 * Во время drag ручкой ширина обновляется в лёгком локальном состоянии
 * (без записи в Zustand/`localStorage` на каждый `pointermove` и с заморозкой
 * `ResizeObserver` от скроллбара), а в пресет вида коммитится ровно один раз
 * на `pointerup`. Клавиатура (`←`/`→`) и двойной клик коммитят сразу и
 * помечают колонку в `manualEdits`, чтобы даже `flex: true` колонка после
 * перезагрузки не отскакивала к краю зоны при совпадении новой ширины со старой.
 */
export function useTableColumnLayout<T extends FieldDef>({
  containerRef,
  fields,
  widthSet,
  setWidth,
  fixedTracksPx,
  fixedTracksCount,
  hasActions = false,
  hasRows,
  viewKey,
}: {
  containerRef: RefObject<HTMLElement | null>;
  fields: readonly ViewField<T>[];
  widthSet: ReadonlySet<string>;
  setWidth: (fieldId: string, width: number) => void;
  fixedTracksPx: number;
  fixedTracksCount: number;
  hasActions?: boolean;
  hasRows: boolean;
  viewKey?: string;
}) {
  const [liveResize, setLiveResize] = useState<{ fieldId: string; width: number } | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const [manualEdits, setManualEdits] = useState<Record<string, number>>({});
  const resizingFieldRef = useRef<string | null>(null);
  const dragBaseFieldsRef = useRef<readonly ViewField<T>[]>([]);
  const lastLiveWidthRef = useRef<number | null>(null);
  const editSeqRef = useRef(0);

  /** Помечает колонку как отредактированную вручную после последнего авто-снапшота. */
  const markEdited = useCallback((fieldId: string) => {
    editSeqRef.current += 1;
    const seq = editSeqRef.current;
    setManualEdits((prev) => ({ ...prev, [fieldId]: seq }));
  }, []);

  /** Коммит ручной ширины с фиксацией факта явной правки пользователем. */
  const commitWidth = useCallback(
    (fieldId: string, width: number) => {
      markEdited(fieldId);
      setWidth(fieldId, width);
    },
    [markEdited, setWidth],
  );

  const fittedWidths = useFittedColumnWidths({
    containerRef,
    fields,
    widthSet,
    fixedTracksPx,
    fixedTracksCount,
    hasActions,
    hasRows,
    isResizing,
    viewKey,
    manualEdits,
  });

  const baseFields = useMemo(
    () =>
      fields.map((field) => {
        const width = fittedWidths[field.id];
        return width === undefined || width === field.width ? field : { ...field, width };
      }),
    [fields, fittedWidths],
  );
  const baseFieldsRef = useRef(baseFields);
  baseFieldsRef.current = baseFields;

  const layoutFields = useMemo(
    () =>
      baseFields.map((field) => {
        const width = liveResize?.fieldId === field.id ? liveResize.width : undefined;
        return width === undefined || width === field.width ? field : { ...field, width };
      }),
    [baseFields, liveResize],
  );

  const applyBoundedCommit = useCallback(
    (fieldId: string, rawWidth: number) => {
      const bounded = clampWidthToViewport(
        fieldId,
        rawWidth,
        baseFieldsRef.current,
        containerRef.current,
        fixedTracksPx,
        fixedTracksCount,
        hasActions,
      );
      commitWidth(fieldId, bounded);
    },
    [commitWidth, containerRef, fixedTracksPx, fixedTracksCount, hasActions],
  );

  const onResizeStart = useCallback((fieldId: string) => {
    resizingFieldRef.current = fieldId;
    dragBaseFieldsRef.current = baseFieldsRef.current;
    lastLiveWidthRef.current = null;
    setIsResizing(true);
  }, []);

  const onResize = useCallback(
    (fieldId: string, width: number) => {
      if (resizingFieldRef.current === fieldId) {
        const bounded = clampWidthToViewport(
          fieldId,
          width,
          dragBaseFieldsRef.current,
          containerRef.current,
          fixedTracksPx,
          fixedTracksCount,
          hasActions,
        );
        lastLiveWidthRef.current = bounded;
        setLiveResize({ fieldId, width: bounded });
        return;
      }
      // Шаг клавиатурой (←/→) происходит вне drag-жеста и сразу сохраняется в пресет.
      applyBoundedCommit(fieldId, width);
    },
    [applyBoundedCommit, containerRef, fixedTracksPx, fixedTracksCount, hasActions],
  );

  const onResizeEnd = useCallback(
    (fieldId: string, finalWidth: number | null) => {
      const lastWidth = lastLiveWidthRef.current;
      resizingFieldRef.current = null;
      lastLiveWidthRef.current = null;
      if (finalWidth !== null) {
        const bounded =
          lastWidth ??
          clampWidthToViewport(
            fieldId,
            finalWidth,
            dragBaseFieldsRef.current,
            containerRef.current,
            fixedTracksPx,
            fixedTracksCount,
            hasActions,
          );
        commitWidth(fieldId, bounded);
      }
      setLiveResize(null);
      setIsResizing(false);
    },
    [commitWidth, containerRef, fixedTracksPx, fixedTracksCount, hasActions],
  );

  const onAutoFit = useAutoFitColumn(containerRef, applyBoundedCommit);

  return {
    layoutFields,
    onResizeStart,
    onResize,
    onResizeEnd,
    onAutoFit,
  };
}
