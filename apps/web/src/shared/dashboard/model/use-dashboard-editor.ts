import { useCallback, useMemo, useState } from 'react';
import {
  getDashboardWidgets,
  normalizeDashboardDocument,
  withDashboardWidgets,
  type DashboardCustomRange,
  type DashboardDocument,
  type DashboardDocumentV2,
  type DashboardGlobalFilterConfig,
  type DashboardPeriod,
  type DashboardWidget,
  type DashboardWidgetKind,
  type DashboardWidthMode,
} from '@nodus/contracts';

import {
  SIZE_PRESET_WIDTHS,
  createWidgetTemplate,
  mergeGridLayouts,
  nextFreeY,
  type WidgetSizePreset,
} from './dashboard-editor-templates.js';
import {
  compactVertical,
  getWidgetMinSize,
  GRID_COLS,
  rectsOverlap,
  resizeItem,
  type GridRect,
} from './grid-layout-engine.js';

export {
  createWidgetTemplate,
  mergeGridLayouts,
  type WidgetSizePreset,
} from './dashboard-editor-templates.js';

const MAX_HISTORY = 30;

/** Единое состояние черновика v2 и стека Undo/Redo — безопасно для React 19 StrictMode. */
interface EditorHistoryState {
  draft: DashboardDocumentV2 | null;
  past: DashboardDocumentV2[];
  future: DashboardDocumentV2[];
}

const EMPTY_HISTORY: EditorHistoryState = { draft: null, past: [], future: [] };

/**
 * Состояние редактора полотна v2 (#1201, #1466): View/Edit, локальный черновик v2,
 * Undo/Redo (30 шагов), настройка ширины (`standard` / `full`) и глобальных фильтров,
 * отслеживание удалённой смены ревизии по WebSocket без затирания черновика.
 */
export function useDashboardEditor(
  serverDoc: DashboardDocument | undefined,
  serverRevision: number,
) {
  const [isEditing, setIsEditing] = useState(false);
  const [baseRevision, setBaseRevision] = useState(0);
  const [history, setHistory] = useState<EditorHistoryState>(EMPTY_HISTORY);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const commitDraft = useCallback((updater: (prev: DashboardDocumentV2) => DashboardDocumentV2) => {
    setHistory((prev) => {
      if (!prev.draft) return prev;
      const next = updater(prev.draft);
      if (next === prev.draft) return prev;
      return {
        draft: next,
        past: [...prev.past.slice(-(MAX_HISTORY - 1)), prev.draft],
        future: [],
      };
    });
  }, []);

  const enterEdit = useCallback(
    (overrideDoc?: DashboardDocument) => {
      const source = overrideDoc ?? serverDoc;
      if (!source) return;
      const normalized = normalizeDashboardDocument(structuredClone(source));
      setHistory({ draft: normalized, past: [], future: [] });
      setBaseRevision(serverRevision);
      setSelectedId(null);
      setIsEditing(true);
    },
    [serverDoc, serverRevision],
  );

  const cancelEdit = useCallback(() => {
    setIsEditing(false);
    setHistory(EMPTY_HISTORY);
    setSelectedId(null);
  }, []);

  const finishEdit = useCallback((newRevision: number) => {
    setBaseRevision(newRevision);
    setIsEditing(false);
    setHistory(EMPTY_HISTORY);
    setSelectedId(null);
  }, []);

  const addWidget = useCallback(
    (kind: DashboardWidgetKind) => {
      if (!history.draft || getDashboardWidgets(history.draft).length >= 40) return;
      const createdId = `w-${kind}-${crypto.randomUUID().slice(0, 8)}`;
      commitDraft((prev) => {
        const widgets = getDashboardWidgets(prev);
        if (widgets.length >= 40) return prev;
        const created = createWidgetTemplate(kind, widgets, createdId);
        return withDashboardWidgets(prev, [...widgets, created]);
      });
      setSelectedId(createdId);
    },
    [commitDraft, history.draft],
  );

  const updateWidget = useCallback(
    (id: string, nextWidget: DashboardWidget) => {
      commitDraft((prev) => {
        const widgets = getDashboardWidgets(prev);
        const current = widgets.find((w) => w.id === id);
        if (!current) return prev;
        const layoutChanged =
          current.layout.x !== nextWidget.layout.x ||
          current.layout.y !== nextWidget.layout.y ||
          current.layout.w !== nextWidget.layout.w ||
          current.layout.h !== nextWidget.layout.h;
        const replaced = withDashboardWidgets(
          prev,
          widgets.map((w) => (w.id === id ? nextWidget : w)),
        );
        if (!layoutChanged) return replaced;
        const rects: GridRect[] = widgets.map((w) => ({
          i: w.id,
          x: w.id === id ? nextWidget.layout.x : w.layout.x,
          y: w.id === id ? nextWidget.layout.y : w.layout.y,
          w: w.layout.w,
          h: w.layout.h,
        }));
        const { minW, minH } = getWidgetMinSize(nextWidget.kind);
        return mergeGridLayouts(
          replaced,
          resizeItem(rects, id, nextWidget.layout.w, nextWidget.layout.h, GRID_COLS, minW, minH),
        );
      });
    },
    [commitDraft],
  );

  const duplicateWidget = useCallback(
    (id: string) => {
      if (!history.draft || getDashboardWidgets(history.draft).length >= 40) return;
      const source = getDashboardWidgets(history.draft).find((w) => w.id === id);
      if (!source) return;
      const cloneId = `w-${source.kind}-${crypto.randomUUID().slice(0, 8)}`;
      commitDraft((prev) => {
        const widgets = getDashboardWidgets(prev);
        if (widgets.length >= 40) return prev;
        const orig = widgets.find((w) => w.id === id);
        if (!orig) return prev;
        const copy: DashboardWidget = {
          ...structuredClone(orig),
          id: cloneId,
          layout: { ...orig.layout, y: nextFreeY(widgets) },
        };
        return withDashboardWidgets(prev, [...widgets, copy]);
      });
      setSelectedId(cloneId);
    },
    [commitDraft, history.draft],
  );

  const removeWidget = useCallback(
    (id: string) => {
      commitDraft((prev) =>
        withDashboardWidgets(
          prev,
          getDashboardWidgets(prev).filter((w) => w.id !== id),
        ),
      );
      setSelectedId((curr) => (curr === id ? null : curr));
    },
    [commitDraft],
  );

  const applyLayout = useCallback(
    (items: readonly { i: string; x: number; y: number; w: number; h: number }[]) => {
      commitDraft((prev) => mergeGridLayouts(prev, items));
    },
    [commitDraft],
  );

  const resizePreset = useCallback(
    (id: string, preset: WidgetSizePreset) => {
      const targetW = SIZE_PRESET_WIDTHS[preset];
      commitDraft((prev) => {
        const widgets = getDashboardWidgets(prev);
        const target = widgets.find((w) => w.id === id);
        if (!target) return prev;
        const nextX = Math.min(target.layout.x, GRID_COLS - targetW);
        const rects: GridRect[] = widgets.map((w) => ({
          i: w.id,
          x: w.id === id ? nextX : w.layout.x,
          y: w.layout.y,
          w: w.layout.w,
          h: w.layout.h,
        }));
        return mergeGridLayouts(prev, resizeItem(rects, id, targetW, target.layout.h, GRID_COLS));
      });
    },
    [commitDraft],
  );

  /** Клавиатурная альтернатива перетаскиванию (WCAG 2.5.7): шаг вверх/вниз без наложений. */
  const moveStep = useCallback(
    (id: string, direction: 'up' | 'down') => {
      commitDraft((prev) => {
        const widgets = getDashboardWidgets(prev);
        const target = widgets.find((w) => w.id === id);
        if (!target) return prev;
        const nextY = direction === 'up' ? Math.max(0, target.layout.y - 2) : target.layout.y + 2;
        const moved: GridRect = { ...target.layout, i: id, y: nextY };
        const rects: GridRect[] = widgets.map((w) => {
          if (w.id === id) return moved;
          const r: GridRect = { i: w.id, ...w.layout };
          return rectsOverlap(moved, r) ? { ...r, y: moved.y + moved.h } : r;
        });
        return mergeGridLayouts(prev, compactVertical(rects, id, GRID_COLS));
      });
    },
    [commitDraft],
  );

  /** Меняет авторский режим ширины полотна (`standard` | `full`). */
  const setWidthMode = useCallback(
    (widthMode: DashboardWidthMode) => {
      commitDraft((prev) =>
        prev.layoutSettings.widthMode === widthMode
          ? prev
          : { ...prev, layoutSettings: { ...prev.layoutSettings, widthMode } },
      );
    },
    [commitDraft],
  );

  /** Обновляет набор глобальных фильтров шапки документа. */
  const setGlobalFilters = useCallback(
    (globalFilters: DashboardGlobalFilterConfig[]) => {
      commitDraft((prev) => ({ ...prev, globalFilters }));
    },
    [commitDraft],
  );

  /** Меняет период по умолчанию в документе. */
  const setDefaultPeriod = useCallback(
    (period: DashboardPeriod, customRange?: DashboardCustomRange) => {
      commitDraft((prev) => ({
        ...prev,
        defaults: { period, ...(period === 'custom' && customRange ? { customRange } : {}) },
      }));
    },
    [commitDraft],
  );

  const undo = useCallback(() => {
    setHistory((prev) => {
      if (!prev.draft || prev.past.length === 0) return prev;
      const previous = prev.past[prev.past.length - 1]!;
      return {
        draft: previous,
        past: prev.past.slice(0, -1),
        future: [prev.draft, ...prev.future.slice(0, MAX_HISTORY - 1)],
      };
    });
  }, []);

  const redo = useCallback(() => {
    setHistory((prev) => {
      if (!prev.draft || prev.future.length === 0) return prev;
      const next = prev.future[0]!;
      return {
        draft: next,
        past: [...prev.past.slice(-(MAX_HISTORY - 1)), prev.draft],
        future: prev.future.slice(1),
      };
    });
  }, []);

  const selectedWidget = useMemo(
    () =>
      history.draft && selectedId
        ? (getDashboardWidgets(history.draft).find((w) => w.id === selectedId) ?? null)
        : null,
    [history.draft, selectedId],
  );

  const hasRemoteUpdate = isEditing && serverRevision > baseRevision;
  const dirty = isEditing && history.past.length > 0;

  return {
    isEditing,
    baseRevision,
    draft: history.draft,
    dirty,
    hasRemoteUpdate,
    selectedId,
    selectedWidget,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    setSelectedId,
    enterEdit,
    cancelEdit,
    finishEdit,
    addWidget,
    updateWidget,
    duplicateWidget,
    removeWidget,
    applyLayout,
    resizePreset,
    moveStep,
    setWidthMode,
    setGlobalFilters,
    setDefaultPeriod,
    undo,
    redo,
  };
}
