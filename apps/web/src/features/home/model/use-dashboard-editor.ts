import { useCallback, useMemo, useState } from 'react';
import type { DashboardDocument, DashboardWidget, DashboardWidgetKind } from '@nodus/contracts';

import {
  SIZE_PRESET_WIDTHS,
  createWidgetTemplate,
  mergeGridLayouts,
  nextFreeY,
  type WidgetSizePreset,
} from './dashboard-editor-templates.js';

export {
  createWidgetTemplate,
  mergeGridLayouts,
  type WidgetSizePreset,
} from './dashboard-editor-templates.js';

const MAX_HISTORY = 30;

/** Единое состояние черновика и стека Undo/Redo — без вложенных `setState` в React 19 StrictMode. */
interface EditorHistoryState {
  draft: DashboardDocument | null;
  past: DashboardDocument[];
  future: DashboardDocument[];
}

const EMPTY_HISTORY: EditorHistoryState = { draft: null, past: [], future: [] };

/**
 * Состояние редактора Главной (#1201): строгий View/Edit, локальный черновик,
 * история Undo/Redo (до 30 шагов) на чистых переходах без сайд-эффектов в updater
 * (безопасно для `<StrictMode>`), отслеживание чужих обновлений ревизии по WS
 * без затирания незавершённой работы редактора.
 */
export function useDashboardEditor(
  serverDoc: DashboardDocument | undefined,
  serverRevision: number,
) {
  const [isEditing, setIsEditing] = useState(false);
  const [baseRevision, setBaseRevision] = useState(0);
  const [history, setHistory] = useState<EditorHistoryState>(EMPTY_HISTORY);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const commitDraft = useCallback((updater: (prev: DashboardDocument) => DashboardDocument) => {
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

  const enterEdit = useCallback(() => {
    if (!serverDoc) return;
    setHistory({ draft: structuredClone(serverDoc), past: [], future: [] });
    setBaseRevision(serverRevision);
    setSelectedId(null);
    setIsEditing(true);
  }, [serverDoc, serverRevision]);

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
      if (!history.draft || history.draft.widgets.length >= 40) return;
      const createdId = `w-${kind}-${crypto.randomUUID().slice(0, 8)}`;
      commitDraft((prev) => {
        if (prev.widgets.length >= 40) return prev;
        const created = createWidgetTemplate(kind, prev.widgets, createdId);
        return { ...prev, widgets: [...prev.widgets, created] };
      });
      setSelectedId(createdId);
    },
    [commitDraft, history.draft],
  );

  const updateWidget = useCallback(
    (id: string, nextWidget: DashboardWidget) => {
      commitDraft((prev) => ({
        ...prev,
        widgets: prev.widgets.map((w) => (w.id === id ? nextWidget : w)),
      }));
    },
    [commitDraft],
  );

  const duplicateWidget = useCallback(
    (id: string) => {
      if (!history.draft || history.draft.widgets.length >= 40) return;
      const source = history.draft.widgets.find((w) => w.id === id);
      if (!source) return;
      const cloneId = `w-${source.kind}-${crypto.randomUUID().slice(0, 8)}`;
      commitDraft((prev) => {
        if (prev.widgets.length >= 40) return prev;
        const orig = prev.widgets.find((w) => w.id === id);
        if (!orig) return prev;
        const copy: DashboardWidget = {
          ...structuredClone(orig),
          id: cloneId,
          layout: { ...orig.layout, y: nextFreeY(prev.widgets) },
        };
        return { ...prev, widgets: [...prev.widgets, copy] };
      });
      setSelectedId(cloneId);
    },
    [commitDraft, history.draft],
  );

  const removeWidget = useCallback(
    (id: string) => {
      commitDraft((prev) => ({
        ...prev,
        widgets: prev.widgets.filter((w) => w.id !== id),
      }));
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
      commitDraft((prev) => ({
        ...prev,
        widgets: prev.widgets.map((w) => {
          if (w.id !== id) return w;
          const x = Math.min(w.layout.x, 12 - targetW);
          return { ...w, layout: { ...w.layout, x, w: targetW } };
        }),
      }));
    },
    [commitDraft],
  );

  /** Клавиатурная альтернатива перетаскиванию (WCAG 2.5.7): шаг вверх/вниз. */
  const moveStep = useCallback(
    (id: string, direction: 'up' | 'down') => {
      commitDraft((prev) => ({
        ...prev,
        widgets: prev.widgets.map((w) => {
          if (w.id !== id) return w;
          const nextY = direction === 'up' ? Math.max(0, w.layout.y - 2) : w.layout.y + 2;
          return { ...w, layout: { ...w.layout, y: nextY } };
        }),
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
        ? (history.draft.widgets.find((w) => w.id === selectedId) ?? null)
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
    undo,
    redo,
  };
}
