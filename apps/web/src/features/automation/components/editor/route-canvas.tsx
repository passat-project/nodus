import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ControlButton,
  type Connection,
  type Edge,
  type IsValidConnection,
  type Node,
  type OnDelete,
  type OnNodeDrag,
  type XYPosition,
} from '@xyflow/react';
import { LayoutGrid, Redo2, Undo2 } from 'lucide-react';
import type { WorkflowDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { FlowCanvas } from '../../../../shared/flow/flow-canvas.js';
import {
  START_EDGE_ID,
  START_NODE_ID,
  buildRouteGraph,
  transitionOfAnyNode,
} from '../../../../shared/flow/route-graph.js';
import { handleIdOf } from '../../model/route-doc-ops.js';
import { useRouteDocStore } from '../../model/route-doc-store.js';
import type { RouteCanvasOverlay } from './route-editor-overlay.types.js';

/**
 * Холст редактора маршрута (#378 ред. 2): граф из документа стора (общая
 * раскладка), перетаскивание живёт локально и попадает в документ одним
 * шагом на отпускании; соединение точек, перенос концов стрелок, подписи
 * вдоль стрелок, удаление выделенного (Delete) и отмена/повтор (Ctrl+Z /
 * Ctrl+Y и кнопки слева внизу). «Упорядочить» — там же, в наклонном стеку
 * холста: это инструмент схемы, а не действие бара (ревизия UI v3, #857).
 * Без права — только просмотр.
 */
/** Перевод вида после «Упорядочить», мс: узлы уже на местах, вид доезжает. */
const TIDY_VIEW_MS = 200;

export function RouteCanvas({
  workflow,
  editable,
  problemStageIds,
  overlay,
  onTidy,
  onOpenCreation,
}: {
  workflow: WorkflowDetail;
  editable: boolean;
  problemStageIds: ReadonlySet<string>;
  /** Подключаемый слой схемы проекта (области, карточки работ, связи и вехи, ADR-0065 п. 4). */
  overlay?: RouteCanvasOverlay | null;
  /** «Упорядочить»: авторасстановка — решает редактор; вписывает холст. */
  onTidy: () => void;
  /** Узел «Создание» ведёт на вкладку «Форма создания» (единая модель, #857). */
  onOpenCreation: () => void;
}) {
  const doc = useRouteDocStore((s) => s.document);
  // Ключ вписывания — из ТОГО же снапшота стора, что и граф. `workflow.id`
  // приходит с пропсом на коммит раньше документа, и холст успевал вписать
  // прежний граф под новый тип (#857, Д1).
  const docWorkflowId = useRouteDocStore((s) => s.workflowId);
  const selection = useRouteDocStore((s) => s.selection);
  const canUndo = useRouteDocStore((s) => s.past.length > 0);
  const canRedo = useRouteDocStore((s) => s.future.length > 0);
  const [drag, setDrag] = useState<{ id: string; position: XYPosition } | null>(null);
  // «Упорядочить»: узлы те же, раскладка новая — вписывание ведёт отдельный
  // такт ключа (плавно); смена типа его сбрасывает.
  const [tidy, setTidy] = useState({ key: docWorkflowId, n: 0 });
  if (tidy.key !== docWorkflowId) setTidy({ key: docWorkflowId, n: 0 });

  const graph = useMemo(
    () =>
      buildRouteGraph(doc, {
        readOnly: !editable,
        problemStageIds,
        selection,
        stageEntityCounts: workflow.stageEntityCounts,
        onSelectTransition: (id) => {
          overlay?.onClearSelection?.();
          useRouteDocStore.getState().select({ kind: 'transition', id });
        },
        onLabelT: editable ? (id, t) => useRouteDocStore.getState().setLabelT(id, t) : undefined,
        onBend: editable
          ? (id, param, value) => useRouteDocStore.getState().setEdgeBend(id, param, value)
          : undefined,
      }),
    [doc, selection, editable, problemStageIds, workflow.stageEntityCounts, overlay],
  );

  // Живой drag: узел маршрута (и старт за начальным статусом) едут локально;
  // узлы внешнего слоя схемы проекта склеиваются поверх в единый граф.
  const nodes = useMemo(() => {
    const baseNodes = !drag
      ? graph.nodes
      : (() => {
          const dragged = graph.nodes.find((n) => n.id === drag.id);
          const dx = dragged ? drag.position.x - dragged.position.x : 0;
          const dy = dragged ? drag.position.y - dragged.position.y : 0;
          const initialDragged = dragged?.type === 'status' && Boolean(dragged.data.isInitial);
          return graph.nodes.map((n) => {
            if (n.id === drag.id) return { ...n, position: drag.position };
            if (initialDragged && n.id === START_NODE_ID) {
              return { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } };
            }
            return n;
          });
        })();
    return overlay ? [...baseNodes, ...overlay.nodes] : baseNodes;
  }, [graph.nodes, drag, overlay]);

  const edges = useMemo(() => {
    if (!overlay) return graph.edges;
    const decorated = overlay.decorateEdge ? graph.edges.map(overlay.decorateEdge) : graph.edges;
    return [...decorated, ...overlay.edges];
  }, [graph.edges, overlay]);

  const onNodeDrag: OnNodeDrag<Node> = useCallback(
    (_event, node) => {
      if (overlay?.ownsNode(node.id)) {
        overlay.onNodeDrag?.(node.id, node.position);
        return;
      }
      setDrag({ id: node.id, position: node.position });
    },
    [overlay],
  );

  const onNodeDragStop: OnNodeDrag<Node> = useCallback(
    (_event, node) => {
      if (overlay?.ownsNode(node.id)) {
        overlay.onNodeDragStop?.(node.id, node.position);
        return;
      }
      const store = useRouteDocStore.getState();
      const anyTransition = transitionOfAnyNode(node.id);
      if (anyTransition) store.setAnyAnchor(anyTransition, node.position);
      else if (node.type === 'status') store.setStagePosition(node.id, node.position);
      setDrag(null);
    },
    [overlay],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      if (overlay?.onConnect?.(connection)) {
        useRouteDocStore.getState().select(null);
        return;
      }
      const store = useRouteDocStore.getState();
      if (connection.source === START_NODE_ID) {
        store.patchStage(connection.target, { isInitial: true });
        return;
      }
      store.connect({
        source: connection.source,
        target: connection.target,
        sourceHandle: handleIdOf(connection.sourceHandle),
        targetHandle: handleIdOf(connection.targetHandle),
      });
    },
    [overlay],
  );

  const onReconnect = useCallback((edge: Edge, connection: Connection) => {
    const store = useRouteDocStore.getState();
    if (edge.id === START_EDGE_ID) {
      store.patchStage(connection.target, { isInitial: true });
      return;
    }
    store.reconnect(edge.id, {
      source: connection.source,
      target: connection.target,
      sourceHandle: handleIdOf(connection.sourceHandle),
      targetHandle: handleIdOf(connection.targetHandle),
    });
  }, []);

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
      const transitionIds = [
        ...removedNodes.map((n) => transitionOfAnyNode(n.id)).filter((id) => id !== null),
        ...removedEdges
          .filter((e) => e.id !== START_EDGE_ID && !overlay?.ownsEdge(e.id))
          .map((e) => e.id),
      ];
      if (stageIds.length > 0 || transitionIds.length > 0) {
        useRouteDocStore.getState().removeElements(stageIds, transitionIds);
      }
    },
    [overlay],
  );

  // Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y — вне полей ввода (свои поля и редакторы
  // текста отменяют сами).
  useEffect(() => {
    if (!editable) return;
    const handler = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      // Открытый диалог (публикация, уход со страницы) — документ за ним не трогаем.
      if (document.querySelector('[role="dialog"]')) return;
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        useRouteDocStore.getState().undo();
      } else if ((key === 'z' && event.shiftKey) || key === 'y') {
        event.preventDefault();
        useRouteDocStore.getState().redo();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [editable]);

  // Действие (#633) не узел холста: Delete снимает его, пока оно выделено
  // в панели. Статусы и стрелки удаляет сам React Flow (onDelete).
  useEffect(() => {
    if (!editable) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (document.querySelector('[role="dialog"]')) return;
      const selection = useRouteDocStore.getState().selection;
      if (selection?.kind !== 'action') return;
      event.preventDefault();
      useRouteDocStore.getState().removeAction(selection.id);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [editable]);

  return (
    <FlowCanvas
      nodes={nodes}
      edges={edges}
      extraNodeTypes={overlay?.extraNodeTypes}
      extraEdgeTypes={overlay?.extraEdgeTypes}
      fitKey={tidy.n ? `${docWorkflowId}:${tidy.n}` : docWorkflowId}
      fitDuration={tidy.n ? TIDY_VIEW_MS : 0}
      interactive={editable}
      onConnect={onConnect}
      onReconnect={onReconnect}
      isValidConnection={isValidConnection}
      onDelete={onDelete}
      onNodeDrag={onNodeDrag}
      onNodeDragStop={onNodeDragStop}
      onNodeClick={(_event, node) => {
        if (overlay?.onNodeClick?.(node)) {
          useRouteDocStore.getState().select(null);
          return;
        }
        overlay?.onClearSelection?.();
        const store = useRouteDocStore.getState();
        const anyTransition = transitionOfAnyNode(node.id);
        if (anyTransition) store.select({ kind: 'transition', id: anyTransition });
        else if (node.type === 'status') store.select({ kind: 'stage', id: node.id });
        else if (node.id === START_NODE_ID) onOpenCreation();
      }}
      onNodeDoubleClick={
        overlay?.onNodeDoubleClick ? (_event, node) => overlay.onNodeDoubleClick?.(node) : undefined
      }
      onEdgeClick={(_event, edge) => {
        if (overlay?.onEdgeClick?.(edge)) {
          useRouteDocStore.getState().select(null);
          return;
        }
        overlay?.onClearSelection?.();
        if (edge.id !== START_EDGE_ID) {
          useRouteDocStore.getState().select({ kind: 'transition', id: edge.id });
        }
      }}
      onPaneClick={() => {
        overlay?.onClearSelection?.();
        useRouteDocStore.getState().select(null);
      }}
      controls={
        editable ? (
          <>
            <ControlButton
              onClick={() => useRouteDocStore.getState().undo()}
              disabled={!canUndo}
              title={ui.automation.undo}
              aria-label={ui.automation.undo}
            >
              <Undo2 strokeWidth={1.75} />
            </ControlButton>
            <ControlButton
              onClick={() => useRouteDocStore.getState().redo()}
              disabled={!canRedo}
              title={ui.automation.redo}
              aria-label={ui.automation.redo}
            >
              <Redo2 strokeWidth={1.75} />
            </ControlButton>
            <ControlButton
              onClick={() => {
                onTidy();
                setTidy((prev) => ({ key: prev.key, n: prev.n + 1 }));
              }}
              title={ui.automation.tidyUp}
              aria-label={ui.automation.tidyUp}
            >
              <LayoutGrid strokeWidth={1.75} />
            </ControlButton>
          </>
        ) : null
      }
    />
  );
}
