import { useCallback, useMemo, useRef, useState, type RefObject } from 'react';

import { useAutoFitColumn } from './use-autofit-column.js';
import { useFittedColumnWidths } from './use-fitted-columns.js';
import type { FieldDef, ViewField } from './use-view-fields.js';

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

  const layoutFields = useMemo(
    () =>
      fields.map((field) => {
        const width = liveResize?.fieldId === field.id ? liveResize.width : fittedWidths[field.id];
        return width === undefined || width === field.width ? field : { ...field, width };
      }),
    [fields, fittedWidths, liveResize],
  );

  const onResizeStart = useCallback((fieldId: string) => {
    resizingFieldRef.current = fieldId;
    setIsResizing(true);
  }, []);

  const onResize = useCallback(
    (fieldId: string, width: number) => {
      if (resizingFieldRef.current === fieldId) {
        setLiveResize({ fieldId, width });
        return;
      }
      // Шаг клавиатурой (←/→) происходит вне drag-жеста и сразу сохраняется в пресет.
      commitWidth(fieldId, width);
    },
    [commitWidth],
  );

  const onResizeEnd = useCallback(
    (fieldId: string, finalWidth: number | null) => {
      resizingFieldRef.current = null;
      if (finalWidth !== null) commitWidth(fieldId, finalWidth);
      setLiveResize(null);
      setIsResizing(false);
    },
    [commitWidth],
  );

  const onAutoFit = useAutoFitColumn(containerRef, commitWidth);

  return {
    layoutFields,
    onResizeStart,
    onResize,
    onResizeEnd,
    onAutoFit,
  };
}
