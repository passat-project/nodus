import { useCallback, useMemo, useRef, useState, type RefObject } from 'react';
import { VIEW_FIELD_MAX_WIDTH } from '@nodus/contracts';

import { useAutoFitColumn } from './use-autofit-column.js';
import { useFittedColumnWidths } from './use-fitted-columns.js';
import type { FieldDef, ViewField } from './use-view-fields.js';
import { uiPx } from '../ui/ui-scale.js';

/**
 * Ограничивает новую ручную ширину колонки `fieldId` пределами
 * `minWidth .. VIEW_FIELD_MAX_WIDTH` без зажима по ширине экрана (#1764):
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
  const manualMax = Math.max(uiPx(target.maxWidth ?? 640), VIEW_FIELD_MAX_WIDTH);
  return Math.round(Math.min(manualMax, Math.max(fieldMin, rawWidth)));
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
      const bounded = clampManualWidth(fieldId, rawWidth, baseFieldsRef.current);
      commitWidth(fieldId, bounded);
    },
    [commitWidth],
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
        const bounded = clampManualWidth(fieldId, width, dragBaseFieldsRef.current);
        lastLiveWidthRef.current = bounded;
        setLiveResize({ fieldId, width: bounded });
        return;
      }
      // Шаг клавиатурой (←/→) происходит вне drag-жеста и сразу сохраняется в пресет.
      applyBoundedCommit(fieldId, width);
    },
    [applyBoundedCommit],
  );

  const onResizeEnd = useCallback(
    (fieldId: string, finalWidth: number | null) => {
      const lastWidth = lastLiveWidthRef.current;
      resizingFieldRef.current = null;
      lastLiveWidthRef.current = null;
      if (finalWidth !== null) {
        const bounded =
          lastWidth ?? clampManualWidth(fieldId, finalWidth, dragBaseFieldsRef.current);
        commitWidth(fieldId, bounded);
      }
      setLiveResize(null);
      setIsResizing(false);
    },
    [commitWidth],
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
