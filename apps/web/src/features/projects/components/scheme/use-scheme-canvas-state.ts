import { useCallback, useEffect, useState } from 'react';
import type { XYPosition } from '@xyflow/react';
import type { ProjectSchemeDocument } from '@nodus/contracts';

import type { SchemeContextMenuState } from './scheme-context-menu.js';
import type { SchemeSelection } from './scheme-inspector-area.js';

/**
 * Общее UI-состояние интерактивного холста схемы проекта (единого и автономного):
 * выделение, режим правки группы по двойному клику (`Esc` закрывает), раскрытые статусы
 * карточек, контекстное меню ПКМ, drag-позиция и локальное сворачивание областей в `readOnly`.
 */
export function useSchemeCanvasUiState({
  readOnly,
  scheme,
  onUpdateScheme,
}: {
  readOnly: boolean;
  scheme: ProjectSchemeDocument;
  onUpdateScheme: (updater: (prev: ProjectSchemeDocument) => ProjectSchemeDocument) => void;
}) {
  const [selected, setSelected] = useState<SchemeSelection>(null);
  const [editingAreaId, setEditingAreaId] = useState<string | null>(null);
  const [expandedCardIds, setExpandedCardIds] = useState<ReadonlySet<string>>(() => new Set());
  const [contextMenu, setContextMenu] = useState<SchemeContextMenuState | null>(null);
  const [drag, setDrag] = useState<{ id: string; position: XYPosition } | null>(null);
  const [localCollapsed, setLocalCollapsed] = useState<Readonly<Record<string, boolean>>>({});

  // Esc выходит из режима правки карточек внутри области.
  useEffect(() => {
    if (!editingAreaId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEditingAreaId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editingAreaId]);

  const resetUiState = useCallback(() => {
    setSelected(null);
    setEditingAreaId(null);
    setExpandedCardIds(new Set());
    setContextMenu(null);
    setDrag(null);
    setLocalCollapsed({});
  }, []);

  const toggleCollapseArea = useCallback(
    (areaId: string) => {
      if (editingAreaId === areaId) setEditingAreaId(null);
      if (readOnly) {
        const cur = localCollapsed[areaId] ?? scheme.areas.find((a) => a.id === areaId)?.collapsed;
        setLocalCollapsed((prev) => ({ ...prev, [areaId]: !cur }));
        return;
      }
      onUpdateScheme((prev) => ({
        ...prev,
        areas: prev.areas.map((a) => (a.id === areaId ? { ...a, collapsed: !a.collapsed } : a)),
      }));
    },
    [editingAreaId, readOnly, localCollapsed, scheme.areas, onUpdateScheme],
  );

  const toggleCardStages = useCallback((cardId: string) => {
    setExpandedCardIds((prev) => {
      const next = new Set(prev);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      return next;
    });
  }, []);

  const toggleEditArea = useCallback((areaId: string) => {
    setEditingAreaId((prev) => (prev === areaId ? null : areaId));
  }, []);

  return {
    selected,
    setSelected,
    editingAreaId,
    setEditingAreaId,
    expandedCardIds,
    contextMenu,
    setContextMenu,
    drag,
    setDrag,
    localCollapsed,
    resetUiState,
    toggleCollapseArea,
    toggleCardStages,
    toggleEditArea,
  };
}
