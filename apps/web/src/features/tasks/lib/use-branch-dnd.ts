import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import type { TaskBranchNode } from '@nodus/contracts';

import { collectTaskTreeIds } from '../api/task-hierarchy-api.js';
import { STANDALONE_DROP_ID } from '../components/task-branch-node.js';

/**
 * Логика drag-and-drop дерева подзадач в левой панели (#1965):
 * проверяет запрещённые цели (себя, потомков, текущего родителя, закрытые задачи),
 * автоматически раскрывает свёрнутые ветки через 700 мс наведения и вызывает
 * перепривязку (`onReparent`) при успешном броске.
 */
export function useBranchDnd({
  root,
  enabled,
  collapsed,
  onExpand,
  onReparent,
}: {
  root: TaskBranchNode | undefined;
  enabled: boolean;
  collapsed: ReadonlySet<string>;
  onExpand: (id: string) => void;
  onReparent: (
    taskId: string,
    nextParentId: string | null,
    previousParentId: string | null,
  ) => void;
}) {
  const [dragging, setDragging] = useState<{
    node: TaskBranchNode;
    parentId: string | null;
  } | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const expandTimerRef = useRef<number | null>(null);

  const clearExpandTimer = useCallback(() => {
    if (expandTimerRef.current !== null) {
      window.clearTimeout(expandTimerRef.current);
      expandTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearExpandTimer, [clearExpandTimer]);

  const desktopSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );
  const emptySensors = useSensors();
  const sensors = enabled ? desktopSensors : emptySensors;

  const nodeIndex = useMemo(() => {
    const map = new Map<string, TaskBranchNode>();
    const walk = (n: TaskBranchNode) => {
      map.set(n.id, n);
      for (const c of n.children) walk(c);
    };
    if (root) walk(root);
    return map;
  }, [root]);

  const draggingDescendants = useMemo(() => {
    if (!dragging || !root) return new Set<string>();
    return collectTaskTreeIds(root, dragging.node.id).descendants;
  }, [root, dragging]);

  const isInvalidDropTarget = useCallback(
    (targetId: string): boolean => {
      if (!dragging) return true;
      if (targetId === STANDALONE_DROP_ID) return dragging.parentId === null;
      if (targetId === dragging.node.id) return true;
      if (targetId === dragging.parentId) return true;
      if (draggingDescendants.has(targetId)) return true;
      const targetNode = nodeIndex.get(targetId);
      if (!targetNode || targetNode.hidden || targetNode.systemState === 'closed') return true;
      return false;
    },
    [dragging, draggingDescendants, nodeIndex],
  );

  const onDragStart = useCallback((event: DragStartEvent) => {
    const data = event.active.data.current as
      { node: TaskBranchNode; parentId: string | null } | undefined;
    if (data) setDragging(data);
  }, []);

  const onDragOver = useCallback(
    (event: DragOverEvent) => {
      const nextOver = event.over?.id ? String(event.over.id) : null;
      setOverId(nextOver);
      clearExpandTimer();
      if (nextOver && nextOver !== STANDALONE_DROP_ID && collapsed.has(nextOver)) {
        expandTimerRef.current = window.setTimeout(() => onExpand(nextOver), 700);
      }
    },
    [clearExpandTimer, collapsed, onExpand],
  );

  const onDragCancel = useCallback(() => {
    clearExpandTimer();
    setDragging(null);
    setOverId(null);
  }, [clearExpandTimer]);

  const onDragEnd = useCallback(
    (event: DragEndEvent) => {
      clearExpandTimer();
      const currentDrag = dragging;
      const targetId = event.over?.id ? String(event.over.id) : null;
      setDragging(null);
      setOverId(null);
      if (!currentDrag || !targetId || isInvalidDropTarget(targetId)) return;
      onReparent(
        currentDrag.node.id,
        targetId === STANDALONE_DROP_ID ? null : targetId,
        currentDrag.parentId,
      );
    },
    [clearExpandTimer, dragging, isInvalidDropTarget, onReparent],
  );

  return {
    sensors,
    dragging,
    overId,
    isInvalidDropTarget,
    onDragStart,
    onDragOver,
    onDragEnd,
    onDragCancel,
  };
}
