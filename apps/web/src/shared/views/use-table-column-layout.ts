import { useCallback, useMemo, useRef, useState, type RefObject } from 'react';

import { useAutoFitColumn } from './use-autofit-column.js';
import { useFittedColumnWidths } from './use-fitted-columns.js';
import type { FieldDef, ViewField } from './use-view-fields.js';
import { uiPx } from '../ui/ui-scale.js';

/** Зазор сетки строки (`gap-3`) и горизонтальные поля (`px-4`), px. */
const GRID_GAP = uiPx(12);
const ROW_PADDING_X = uiPx(16) * 2;

/**
 * Рассчитывает безопасные ширины колонок при ручном ресайзе или автоподборе,
 * не позволяя таблице вытолкнуть правые колонки и ручки ресайза за край экрана:
 * - при наличии свободного места (`room >= rawWidth`) меняется только целевая колонка;
 * - если не-гибкая колонка расширяется сверх остатка экрана, лишние пиксели мягко
 *   забираются у гибкой (`flex`) колонки вплоть до её `minWidth`;
 * - правый край таблицы остаётся в пределах видимой области (в jsdom с `clientWidth === 0`
 *   ограничение отключается для совместимости модульных тестов).
 */
function resolveBoundedResize<T extends FieldDef>(
  fieldId: string,
  rawWidth: number,
  baseFields: readonly ViewField<T>[],
  container: HTMLElement | null,
  fixedTracksPx: number,
  fixedTracksCount: number,
  hasActions: boolean,
): Record<string, number> {
  const target = baseFields.find((f) => f.id === fieldId);
  if (!target) return { [fieldId]: Math.round(rawWidth) };

  const containerWidth = container?.clientWidth ?? 0;
  const fieldMin = uiPx(target.minWidth ?? 48);
  const fieldMax = uiPx(target.maxWidth ?? 640);
  const clamped = Math.round(Math.min(fieldMax, Math.max(fieldMin, rawWidth)));
  if (containerWidth <= 0) return { [fieldId]: clamped };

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
    containerWidth - ROW_PADDING_X - fixedTracksPx - gapsPx - actionsPx - othersPx,
  );
  const curW = target.width ?? uiPx(target.defaultWidth ?? 120);

  // Если расширяем не-гибкую колонку, пробуем мягко забрать переполнение у гибкой (`flex`) колонки.
  const donorFlex = !target.flex ? baseFields.find((f) => f.flex && f.id !== fieldId) : undefined;
  const donorCur = donorFlex ? (donorFlex.width ?? uiPx(donorFlex.defaultWidth ?? 120)) : 0;
  const donorMin = donorFlex ? uiPx(donorFlex.minWidth ?? 48) : 0;
  const donorSpare = donorFlex ? Math.max(0, donorCur - donorMin) : 0;

  // Если таблица помещается в экран (или с учётом запаса flex-колонки) — держим правую границу в экране.
  const effectiveRoom = room + donorSpare;
  const singleColCap = Math.max(
    fieldMin,
    containerWidth - ROW_PADDING_X - fixedTracksPx - uiPx(48),
  );
  const maxAllowed =
    effectiveRoom >= fieldMin
      ? Math.min(fieldMax, effectiveRoom)
      : Math.min(fieldMax, Math.max(fieldMin, Math.min(curW, singleColCap)));

  const nextWidth = Math.round(Math.min(maxAllowed, Math.max(fieldMin, rawWidth)));
  if (donorFlex && nextWidth > room && donorSpare > 0) {
    const take = Math.min(donorSpare, nextWidth - room);
    return {
      [fieldId]: nextWidth,
      [donorFlex.id]: Math.round(donorCur - take),
    };
  }
  return { [fieldId]: nextWidth };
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
  const [liveResize, setLiveResize] = useState<Record<string, number> | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const [manualEdits, setManualEdits] = useState<Record<string, number>>({});
  const resizingFieldRef = useRef<string | null>(null);
  const dragBaseFieldsRef = useRef<readonly ViewField<T>[]>([]);
  const lastLiveResizeRef = useRef<Record<string, number> | null>(null);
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
        const live = liveResize?.[field.id];
        return live === undefined || live === field.width ? field : { ...field, width: live };
      }),
    [baseFields, liveResize],
  );

  const applyBoundedCommit = useCallback(
    (fieldId: string, rawWidth: number) => {
      const updates = resolveBoundedResize(
        fieldId,
        rawWidth,
        baseFieldsRef.current,
        containerRef.current,
        fixedTracksPx,
        fixedTracksCount,
        hasActions,
      );
      for (const [id, w] of Object.entries(updates)) {
        commitWidth(id, w);
      }
    },
    [commitWidth, containerRef, fixedTracksPx, fixedTracksCount, hasActions],
  );

  const onResizeStart = useCallback((fieldId: string) => {
    resizingFieldRef.current = fieldId;
    dragBaseFieldsRef.current = baseFieldsRef.current;
    lastLiveResizeRef.current = null;
    setIsResizing(true);
  }, []);

  const onResize = useCallback(
    (fieldId: string, width: number) => {
      if (resizingFieldRef.current === fieldId) {
        const updates = resolveBoundedResize(
          fieldId,
          width,
          dragBaseFieldsRef.current,
          containerRef.current,
          fixedTracksPx,
          fixedTracksCount,
          hasActions,
        );
        lastLiveResizeRef.current = updates;
        setLiveResize(updates);
        return;
      }
      // Шаг клавиатурой (←/→) происходит вне drag-жеста и сразу сохраняется в пресет.
      applyBoundedCommit(fieldId, width);
    },
    [applyBoundedCommit, containerRef, fixedTracksPx, fixedTracksCount, hasActions],
  );

  const onResizeEnd = useCallback(
    (fieldId: string, finalWidth: number | null) => {
      const lastUpdates = lastLiveResizeRef.current;
      resizingFieldRef.current = null;
      lastLiveResizeRef.current = null;
      if (finalWidth !== null) {
        const updates =
          lastUpdates ??
          resolveBoundedResize(
            fieldId,
            finalWidth,
            dragBaseFieldsRef.current,
            containerRef.current,
            fixedTracksPx,
            fixedTracksCount,
            hasActions,
          );
        for (const [id, w] of Object.entries(updates)) {
          commitWidth(id, w);
        }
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
