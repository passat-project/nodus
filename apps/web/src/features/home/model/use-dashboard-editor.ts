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

/**
 * Состояние редактора Главной (#1201): строгий View/Edit, локальный черновик,
 * история Undo/Redo (до 30 шагов), отслеживание чужих обновлений ревизии по WS
 * без затирания незавершённой работы редактора.
 */
export function useDashboardEditor(
  serverDoc: DashboardDocument | undefined,
  serverRevision: number,
) {
  const [isEditing, setIsEditing] = useState(false);
  const [baseRevision, setBaseRevision] = useState(0);
  const [draft, setDraft] = useState<DashboardDocument | null>(null);
  const [past, setPast] = useState<DashboardDocument[]>([]);
  const [future, setFuture] = useState<DashboardDocument[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const commitDraft = useCallback((updater: (prev: DashboardDocument) => DashboardDocument) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const next = updater(prev);
      if (next === prev) return prev;
      setPast((history) => [...history.slice(-(MAX_HISTORY - 1)), prev]);
      setFuture([]);
      return next;
    });
  }, []);

  const enterEdit = useCallback(() => {
    if (!serverDoc) return;
    setDraft(structuredClone(serverDoc));
    setBaseRevision(serverRevision);
    setPast([]);
    setFuture([]);
    setSelectedId(null);
    setIsEditing(true);
  }, [serverDoc, serverRevision]);

  const cancelEdit = useCallback(() => {
    setIsEditing(false);
    setDraft(null);
    setPast([]);
    setFuture([]);
    setSelectedId(null);
  }, []);

  const finishEdit = useCallback((newRevision: number) => {
    setBaseRevision(newRevision);
    setIsEditing(false);
    setDraft(null);
    setPast([]);
    setFuture([]);
    setSelectedId(null);
  }, []);

  const addWidget = useCallback(
    (kind: DashboardWidgetKind) => {
      if (!draft || draft.widgets.length >= 40) return;
      const createdId = `w-${kind}-${crypto.randomUUID().slice(0, 8)}`;
      commitDraft((prev) => {
        if (prev.widgets.length >= 40) return prev;
        const created = createWidgetTemplate(kind, prev.widgets, createdId);
        return { ...prev, widgets: [...prev.widgets, created] };
      });
      setSelectedId(createdId);
    },
    [commitDraft, draft],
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
      if (!draft || draft.widgets.length >= 40) return;
      const source = draft.widgets.find((w) => w.id === id);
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
    [commitDraft, draft],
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
    setPast((history) => {
      if (history.length === 0) return history;
      const previous = history[history.length - 1]!;
      setDraft((curr) => {
        if (curr) setFuture((f) => [curr, ...f.slice(0, MAX_HISTORY - 1)]);
        return previous;
      });
      return history.slice(0, -1);
    });
  }, []);

  const redo = useCallback(() => {
    setFuture((nextList) => {
      if (nextList.length === 0) return nextList;
      const next = nextList[0]!;
      setDraft((curr) => {
        if (curr) setPast((p) => [...p.slice(-(MAX_HISTORY - 1)), curr]);
        return next;
      });
      return nextList.slice(1);
    });
  }, []);

  const selectedWidget = useMemo(
    () => (draft && selectedId ? (draft.widgets.find((w) => w.id === selectedId) ?? null) : null),
    [draft, selectedId],
  );

  const hasRemoteUpdate = isEditing && serverRevision > baseRevision;
  const dirty = isEditing && past.length > 0;

  return {
    isEditing,
    baseRevision,
    draft,
    dirty,
    hasRemoteUpdate,
    selectedId,
    selectedWidget,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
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
