import { useCallback, useEffect } from 'react';
import type { Connection, Edge, IsValidConnection, OnDelete } from '@xyflow/react';
import type { ProcessCategory } from '@nodus/contracts';

import {
  START_EDGE_ID,
  START_NODE_ID,
  startBranchIdOfEdge,
  transitionOfAnyNode,
} from '../../../../shared/flow/route-graph.js';
import { queryVisibleDialogs } from '../../../../shared/lib/overlay-layers.js';
import { handleIdOf } from '../../model/route-doc-ops.js';
import { useRouteDocStore } from '../../model/route-doc-store.js';
import type { RouteCanvasOverlay } from './route-editor-overlay.types.js';

/**
 * Клавиатурные сочетания редактора маршрута (вне полей ввода и диалогов):
 * Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y — отмена/повтор; Delete/Backspace — снятие выделенного действия (#633).
 */
export function useRouteCanvasHotkeys(editable: boolean): void {
  useEffect(() => {
    if (!editable) return;
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (queryVisibleDialogs().length > 0) return;
      if (event.ctrlKey || event.metaKey) {
        const key = event.key.toLowerCase();
        if (key === 'z' && !event.shiftKey) {
          event.preventDefault();
          useRouteDocStore.getState().undo();
        } else if ((key === 'z' && event.shiftKey) || key === 'y') {
          event.preventDefault();
          useRouteDocStore.getState().redo();
        }
        return;
      }
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      const sel = useRouteDocStore.getState().selection;
      if (sel?.kind !== 'action') return;
      event.preventDefault();
      useRouteDocStore.getState().removeAction(sel.id);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [editable]);
}

/**
 * Обработчики мутаций графа `RouteCanvas` (соединение, переподключение, валидация
 * соединений и удаление элементов) с делегированием во внешний слой схемы проекта.
 */
export function useRouteCanvasMutations(
  overlay: RouteCanvasOverlay | null | undefined,
  category: ProcessCategory = 'task',
) {
  const onConnect = useCallback(
    (connection: Connection) => {
      if (overlay?.onConnect?.(connection)) {
        useRouteDocStore.getState().select(null);
        return;
      }
      // Защита от порчи черновика маршрута: узлы внешнего слоя (`area:*`/`card:*`) не попадают в `store.connect`.
      if (
        (connection.source && overlay?.ownsNode(connection.source)) ||
        (connection.target && overlay?.ownsNode(connection.target))
      ) {
        return;
      }
      const store = useRouteDocStore.getState();
      if (connection.source === START_NODE_ID) {
        if (category === 'task') {
          store.addStartBranch(connection.target, handleIdOf(connection.targetHandle));
        } else {
          store.patchStage(connection.target, { isInitial: true });
        }
        return;
      }
      store.connect({
        source: connection.source,
        target: connection.target,
        sourceHandle: handleIdOf(connection.sourceHandle),
        targetHandle: handleIdOf(connection.targetHandle),
      });
    },
    [overlay, category],
  );

  const onReconnect = useCallback(
    (edge: Edge, connection: Connection) => {
      if (overlay?.ownsEdge(edge.id)) {
        if (overlay.onReconnect?.(edge, connection)) {
          useRouteDocStore.getState().select(null);
        }
        return;
      }
      if (
        (connection.source && overlay?.ownsNode(connection.source)) ||
        (connection.target && overlay?.ownsNode(connection.target))
      ) {
        return;
      }
      const store = useRouteDocStore.getState();
      if (edge.id === START_EDGE_ID) {
        store.patchStage(connection.target, { isInitial: true });
        return;
      }
      const branchId = startBranchIdOfEdge(edge.id);
      if (branchId) {
        store.reconnectStartBranch(
          branchId,
          connection.target,
          handleIdOf(connection.targetHandle),
        );
        return;
      }
      store.reconnect(edge.id, {
        source: connection.source,
        target: connection.target,
        sourceHandle: handleIdOf(connection.sourceHandle),
        targetHandle: handleIdOf(connection.targetHandle),
      });
    },
    [overlay],
  );

  const isValidConnection: IsValidConnection = useCallback(
    (c) => {
      if (overlay?.isValidConnection) {
        const res = overlay.isValidConnection(c);
        if (res !== null) return res;
      }
      return (
        c.source !== c.target &&
        c.target !== START_NODE_ID &&
        transitionOfAnyNode(c.target) === null &&
        (c.source === START_NODE_ID ||
          transitionOfAnyNode(c.source) !== null ||
          useRouteDocStore.getState().document.stages.some((s) => s.id === c.source))
      );
    },
    [overlay],
  );

  const onDelete: OnDelete = useCallback(
    ({ nodes: removedNodes, edges: removedEdges }) => {
      if (overlay) {
        const extraNodes = removedNodes.filter((n) => overlay.ownsNode(n.id));
        const extraEdges = removedEdges.filter((e) => overlay.ownsEdge(e.id));
        if (extraNodes.length > 0 || extraEdges.length > 0) {
          overlay.onDelete?.(extraNodes, extraEdges);
        }
      }
      const stageIds = removedNodes.filter((n) => n.type === 'status').map((n) => n.id);
      const branchIds = removedEdges
        .map((e) => startBranchIdOfEdge(e.id))
        .filter((id): id is string => id !== null);
      const transitionIds = [
        ...removedNodes.map((n) => transitionOfAnyNode(n.id)).filter((id) => id !== null),
        ...removedEdges
          .filter(
            (e) =>
              e.id !== START_EDGE_ID &&
              startBranchIdOfEdge(e.id) === null &&
              !overlay?.ownsEdge(e.id),
          )
          .map((e) => e.id),
      ];
      if (stageIds.length > 0 || transitionIds.length > 0 || branchIds.length > 0) {
        useRouteDocStore.getState().removeElements(stageIds, transitionIds, branchIds);
      }
    },
    [overlay],
  );

  return { onConnect, onReconnect, isValidConnection, onDelete };
}
