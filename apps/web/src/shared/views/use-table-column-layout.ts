import { useCallback, useMemo, useRef, useState, type RefObject } from 'react';
import { VIEW_FIELD_MAX_WIDTH } from '@nodus/contracts';

import type { ColumnResizeOptions } from './column-resizer.js';
import { useAutoFitColumn } from './use-autofit-column.js';
import { useFittedColumnWidths } from './use-fitted-columns.js';
import type { FieldDef, ViewField } from './use-view-fields.js';
import { uiPx } from '../ui/ui-scale.js';

/**
 * Ограничивает новую ручную ширину колонки `fieldId` пределами
 * `minWidth .. VIEW_FIELD_MAX_WIDTH` без зажима по ширине экрана (#1764, #1836):
 * при выходе суммы колонок за край контейнера таблицы включается штатный
 * горизонтальный скролл (`overflow-auto`, `w-max min-w-full`, `EdgeHints`).
 */
function clampManualWidth<T extends FieldDef>(
  fieldId: string,
  rawWidth: number,
  fields: readonly ViewField<T>[],
): number {
  const target = fields.find((f) => f.id === fieldId);
  if (!target) return Math.round(rawWidth);

  const fieldMin = uiPx(target.minWidth ?? 48);
  return Math.round(Math.min(VIEW_FIELD_MAX_WIDTH, Math.max(fieldMin, rawWidth)));
}

/**
 * Вычисляет пару ширин для `Shift + drag` (модель AG Grid, #1836):
 * перераспределяет дельту между `fieldId` и следующей видимой колонкой справа,
 * оставляя суммарную ширину таблицы неизменной в пределах `minWidth..VIEW_FIELD_MAX_WIDTH`.
 * Для последней колонки (соседа справа нет) работает как обычный одиночный ресайз.
 */
export function computeShiftResizeWidths<T extends FieldDef>(
  fieldId: string,
  rawWidth: number,
  fields: readonly ViewField<T>[],
): Record<string, number> {
  const index = fields.findIndex((f) => f.id === fieldId);
  const target = index >= 0 ? fields[index] : undefined;
  if (!target) return { [fieldId]: Math.round(rawWidth) };

  const neighbor = fields[index + 1];
  if (!neighbor) {
    return { [fieldId]: clampManualWidth(fieldId, rawWidth, fields) };
  }

  const curW = target.width ?? uiPx(target.defaultWidth ?? 120);
  const nextW = neighbor.width ?? uiPx(neighbor.defaultWidth ?? 120);
  const targetMin = uiPx(target.minWidth ?? 48);
  const nextMin = uiPx(neighbor.minWidth ?? 48);

  const desiredDelta = Math.round(rawWidth) - Math.round(curW);
  const minDelta = Math.max(targetMin - curW, nextW - VIEW_FIELD_MAX_WIDTH);
  const maxDelta = Math.min(VIEW_FIELD_MAX_WIDTH - curW, nextW - nextMin);
  const boundedDelta = Math.round(Math.min(maxDelta, Math.max(minDelta, desiredDelta)));

  return {
    [target.id]: Math.round(curW + boundedDelta),
    [neighbor.id]: Math.round(nextW - boundedDelta),
  };
}

/**
 * Единая машина раскладки, ручного ресайза и Excel-автоподбора колонок
 * для всех таблиц портала (`DataTable`, `TaskList`, `ProjectTaskList`, `StructureTab`, #1490, #1836).
 *
 * Во время drag ручкой ширина обновляется в лёгком локальном состоянии
 * (без записи в Zustand/`localStorage` на каждый `pointermove` и с заморозкой
 * `ResizeObserver` от скроллбара), а в пресет вида коммитится ровно один раз
 * на `pointerup`. При зажатом `Shift` перераспределяет ширину с соседом справа
 * без изменения общей ширины таблицы.
 */
export function useTableColumnLayout<T extends FieldDef>({
  containerRef,
  fields,
  widthSet,
  setWidth,
  setWidths,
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
  /** Атомарная запись ширин сразу нескольких колонок (`Shift + drag` с соседом). */
  setWidths?: (widths: Record<string, number>) => void;
  fixedTracksPx: number;
  fixedTracksCount: number;
  hasActions?: boolean;
  hasRows: boolean;
  viewKey?: string;
}) {
  const [liveResize, setLiveResize] = useState<Record<string, number> | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const [manualEdits, setManualEdits] = useState<Record<string, number>>({});
  const resizingFieldRef = useRef<string | null>(null);
  const dragBaseFieldsRef = useRef<readonly ViewField<T>[]>([]);
  const lastLiveWidthsRef = useRef<Record<string, number> | null>(null);
  const editSeqRef = useRef(0);

  /** Помечает одну или несколько колонок как отредактированные вручную. */
  const markEditedMany = useCallback((fieldIds: readonly string[]) => {
    editSeqRef.current += 1;
    const seq = editSeqRef.current;
    setManualEdits((prev) => {
      const next = { ...prev };
      for (const id of fieldIds) next[id] = seq;
      return next;
    });
  }, []);

  /** Коммит ручной ширины одной колонки. */
  const commitWidth = useCallback(
    (fieldId: string, width: number) => {
      markEditedMany([fieldId]);
      setWidth(fieldId, width);
    },
    [markEditedMany, setWidth],
  );

  /** Коммит ручной ширины одной или пары колонок (`Shift + drag`). */
  const commitWidths = useCallback(
    (widths: Record<string, number>) => {
      const entries = Object.entries(widths);
      if (entries.length === 0) return;
      markEditedMany(entries.map(([id]) => id));
      if (entries.length === 1) {
        const [fieldId, width] = entries[0]!;
        setWidth(fieldId, width);
        return;
      }
      if (setWidths) {
        setWidths(widths);
        return;
      }
      for (const [fieldId, width] of entries) setWidth(fieldId, width);
    },
    [markEditedMany, setWidth, setWidths],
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
        const width = liveResize?.[field.id];
        return width === undefined || width === field.width ? field : { ...field, width };
      }),
    [baseFields, liveResize],
  );

  const resolveWidths = useCallback(
    (
      fieldId: string,
      rawWidth: number,
      sourceFields: readonly ViewField<T>[],
      options?: ColumnResizeOptions,
    ): Record<string, number> =>
      options?.shiftKey
        ? computeShiftResizeWidths(fieldId, rawWidth, sourceFields)
        : { [fieldId]: clampManualWidth(fieldId, rawWidth, sourceFields) },
    [],
  );

  const applyBoundedCommit = useCallback(
    (fieldId: string, rawWidth: number, options?: ColumnResizeOptions) => {
      const bounded = resolveWidths(fieldId, rawWidth, baseFieldsRef.current, options);
      commitWidths(bounded);
    },
    [commitWidths, resolveWidths],
  );

  const onResizeStart = useCallback((fieldId: string) => {
    resizingFieldRef.current = fieldId;
    dragBaseFieldsRef.current = baseFieldsRef.current;
    lastLiveWidthsRef.current = null;
    setIsResizing(true);
  }, []);

  const onResize = useCallback(
    (fieldId: string, width: number, options?: ColumnResizeOptions) => {
      if (resizingFieldRef.current === fieldId) {
        const bounded = resolveWidths(fieldId, width, dragBaseFieldsRef.current, options);
        lastLiveWidthsRef.current = bounded;
        setLiveResize(bounded);
        return;
      }
      // Шаг клавиатурой (←/→) происходит вне drag-жеста и сразу сохраняется в пресет.
      applyBoundedCommit(fieldId, width, options);
    },
    [applyBoundedCommit, resolveWidths],
  );

  const onResizeEnd = useCallback(
    (fieldId: string, finalWidth: number | null, options?: ColumnResizeOptions) => {
      const lastWidths = lastLiveWidthsRef.current;
      resizingFieldRef.current = null;
      lastLiveWidthsRef.current = null;
      if (finalWidth !== null) {
        const bounded =
          lastWidths ?? resolveWidths(fieldId, finalWidth, dragBaseFieldsRef.current, options);
        commitWidths(bounded);
      }
      setLiveResize(null);
      setIsResizing(false);
    },
    [commitWidths, resolveWidths],
  );

  const onAutoFit = useAutoFitColumn(containerRef, (fieldId, width) => {
    const bounded = clampManualWidth(fieldId, width, baseFieldsRef.current);
    commitWidth(fieldId, bounded);
  });

  return {
    layoutFields,
    onResizeStart,
    onResize,
    onResizeEnd,
    onAutoFit,
  };
}
