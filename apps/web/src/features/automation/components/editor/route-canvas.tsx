import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type Edge, type Node, type OnNodeDrag, type XYPosition } from '@xyflow/react';
import type { ProcessCategory, WorkflowDetail } from '@nodus/contracts';

import {
  EdgeCurveContextMenu,
  type EdgeCurveMenuState,
} from '../../../../shared/flow/edge-curve-menu.js';
import { FlowCanvas } from '../../../../shared/flow/flow-canvas.js';
import {
  START_EDGE_ID,
  START_NODE_ID,
  buildRouteGraph,
  startBranchEdgeId,
  startBranchIdOfEdge,
  transitionOfAnyNode,
} from '../../../../shared/flow/route-graph.js';
import { useRouteDocStore } from '../../model/route-doc-store.js';
import { RouteCanvasControls } from './editor-parts.js';
import {
  applyRouteDragNodes,
  mergeOverlayStagePorts,
  mergeRouteCanvasEdges,
  type RouteCanvasOverlay,
} from './route-editor-overlay.types.js';
import { useRouteCanvasHotkeys, useRouteCanvasMutations } from './use-route-canvas-handlers.js';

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
  category = 'task',
  editable,
  problemStageIds,
  overlay,
  onTidy,
  onOpenCreation,
}: {
  workflow: WorkflowDetail;
  /** Категория типа: для задач узел «Создание» выделяется, перетаскивается и ветвится (#1808 Р10). */
  category?: ProcessCategory;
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
  const [edgeMenu, setEdgeMenu] = useState<EdgeCurveMenuState | null>(null);
  // «Упорядочить»: узлы те же, раскладка новая — вписывание ведёт отдельный
  // такт ключа (плавно); смена типа его сбрасывает.
  const [tidy, setTidy] = useState({ key: docWorkflowId, n: 0 });
  if (tidy.key !== docWorkflowId) setTidy({ key: docWorkflowId, n: 0 });
  // Держим ссылку на актуальный overlay в ref, чтобы `buildRouteGraph` не пересчитывался на каждый кадр drag.
  const overlayRef = useRef(overlay);
  useEffect(() => {
    overlayRef.current = overlay;
  }, [overlay]);

  const openTransitionCurveMenu = useCallback((id: string, event: React.MouseEvent) => {
    overlayRef.current?.onClearSelection?.();
    useRouteDocStore.getState().select({ kind: 'transition', id });
    const cur = useRouteDocStore.getState().document.layout?.transitions[id]?.curve;
    setEdgeMenu({
      edgeId: id,
      curve: cur === 'bezier' ? 'bezier' : 'orthogonal',
      x: event.clientX,
      y: event.clientY,
    });
  }, []);

  const openStartBranchCurveMenu = useCallback((branchId: string, event: React.MouseEvent) => {
    overlayRef.current?.onClearSelection?.();
    useRouteDocStore.getState().select({ kind: 'start_branch', id: branchId });
    const cur = useRouteDocStore.getState().document.layout?.startBranches?.[branchId]?.curve;
    setEdgeMenu({
      edgeId: startBranchEdgeId(branchId),
      curve: cur === 'bezier' ? 'bezier' : 'orthogonal',
      x: event.clientX,
      y: event.clientY,
    });
  }, []);

  const openOverlayCurveMenu = useCallback((edge: Edge, event: React.MouseEvent) => {
    const curOverlay = overlayRef.current;
    if (!curOverlay) return;
    curOverlay.onEdgeClick?.(edge);
    useRouteDocStore.getState().select(null);
    setEdgeMenu({
      edgeId: edge.id,
      curve: curOverlay.edgeCurveOf?.(edge.id) ?? 'orthogonal',
      x: event.clientX,
      y: event.clientY,
    });
  }, []);

  const graph = useMemo(
    () =>
      buildRouteGraph(doc, {
        readOnly: !editable,
        category,
        problemStageIds,
        selection,
        stageEntityCounts: workflow.stageEntityCounts,
        onSelectTransition: (id) => {
          overlayRef.current?.onClearSelection?.();
          useRouteDocStore.getState().select({ kind: 'transition', id });
        },
        onSelectStartBranch: (branchId) => {
          overlayRef.current?.onClearSelection?.();
          useRouteDocStore.getState().select({ kind: 'start_branch', id: branchId });
        },
        onLabelT: editable ? (id, t) => useRouteDocStore.getState().setLabelT(id, t) : undefined,
        onStartBranchLabelT: editable
          ? (branchId, t) => useRouteDocStore.getState().setStartBranchLabelT(branchId, t)
          : undefined,
        onWaypoints: editable
          ? (id, waypoints) => useRouteDocStore.getState().setEdgeWaypoints(id, waypoints)
          : undefined,
        onStartBranchWaypoints: editable
          ? (branchId, waypoints) =>
              useRouteDocStore.getState().setStartBranchWaypoints(branchId, waypoints)
          : undefined,
        onEdgeContextMenu: editable ? openTransitionCurveMenu : undefined,
        onStartBranchContextMenu: editable ? openStartBranchCurveMenu : undefined,
      }),
    [
      doc,
      category,
      selection,
      editable,
      problemStageIds,
      workflow.stageEntityCounts,
      openTransitionCurveMenu,
      openStartBranchCurveMenu,
    ],
  );

  // Живой drag: узел маршрута (и старт за начальным статусом, если старт не закреплён) едут локально;
  // узлы внешнего слоя схемы проекта склеиваются поверх в единый граф, а статусы
  // получают занятые и выделенные порты от связей схемы.
  const startPinned = Boolean(doc.layout?.start);
  const nodes = useMemo(() => {
    const rawBaseNodes = applyRouteDragNodes(graph.nodes, drag, START_NODE_ID, startPinned);
    if (!overlay) return [...rawBaseNodes];
    return [...mergeOverlayStagePorts(rawBaseNodes, overlay), ...overlay.nodes];
  }, [graph.nodes, drag, overlay, startPinned]);

  const edges = useMemo(
    () => mergeRouteCanvasEdges(graph.edges, overlay, editable ? openOverlayCurveMenu : undefined),
    [graph.edges, overlay, editable, openOverlayCurveMenu],
  );

  const onNodeDragStart: OnNodeDrag<Node> = useCallback(
    (_event, node) => {
      if (overlay?.ownsNode(node.id)) {
        useRouteDocStore.getState().select(null);
        overlay.onNodeDragStart?.(node);
      }
    },
    [overlay],
  );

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
      else if (node.id === START_NODE_ID && category === 'task') {
        store.setStartPosition(node.position);
      } else if (node.type === 'status') store.setStagePosition(node.id, node.position);
      setDrag(null);
    },
    [overlay, category],
  );

  const { onConnect, onReconnect, isValidConnection, onDelete } = useRouteCanvasMutations(
    overlay,
    category,
  );
  useRouteCanvasHotkeys(editable);

  const controls = editable ? (
    <RouteCanvasControls
      canUndo={canUndo}
      canRedo={canRedo}
      onUndo={() => useRouteDocStore.getState().undo()}
      onRedo={() => useRouteDocStore.getState().redo()}
      onTidy={() => {
        onTidy();
        setTidy((prev) => ({ key: prev.key, n: prev.n + 1 }));
      }}
    />
  ) : null;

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
      onNodeDragStart={onNodeDragStart}
      onNodeDrag={onNodeDrag}
      onNodeDragStop={onNodeDragStop}
      onNodeClick={(_event, node) => {
        if (overlay?.onNodeClick?.(node)) return void useRouteDocStore.getState().select(null);
        overlay?.onClearSelection?.();
        const store = useRouteDocStore.getState();
        const anyTransition = transitionOfAnyNode(node.id);
        if (anyTransition) store.select({ kind: 'transition', id: anyTransition });
        else if (node.type === 'status') store.select({ kind: 'stage', id: node.id });
        else if (node.id === START_NODE_ID) {
          if (category === 'task') store.select({ kind: 'start', id: START_NODE_ID });
          else onOpenCreation();
        }
      }}
      onNodeDoubleClick={(_event, node) => {
        if (node.id === START_NODE_ID) {
          onOpenCreation();
          return;
        }
        overlay?.onNodeDoubleClick?.(node);
      }}
      onNodeContextMenu={
        overlay?.onNodeContextMenu
          ? (event, node) => {
              if (overlay.ownsNode(node.id)) {
                event.preventDefault();
                overlay.onNodeContextMenu?.(event, node);
              }
            }
          : undefined
      }
      onEdgeClick={(_event, edge) => {
        setEdgeMenu(null);
        if (overlay?.onEdgeClick?.(edge)) return void useRouteDocStore.getState().select(null);
        overlay?.onClearSelection?.();
        if (edge.id === START_EDGE_ID) return;
        const branchId = startBranchIdOfEdge(edge.id);
        if (branchId) useRouteDocStore.getState().select({ kind: 'start_branch', id: branchId });
        else useRouteDocStore.getState().select({ kind: 'transition', id: edge.id });
      }}
      onEdgeContextMenu={
        editable
          ? (event, edge) => {
              if (edge.id === START_EDGE_ID) return;
              event.preventDefault();
              const branchId = startBranchIdOfEdge(edge.id);
              if (branchId) openStartBranchCurveMenu(branchId, event);
              else if (overlay?.ownsEdge(edge.id)) openOverlayCurveMenu(edge, event);
              else openTransitionCurveMenu(edge.id, event);
            }
          : undefined
      }
      onPaneClick={() => {
        setEdgeMenu(null);
        overlay?.onClearSelection?.();
        useRouteDocStore.getState().select(null);
      }}
      controls={controls}
    >
      <EdgeCurveContextMenu
        menu={edgeMenu}
        onSelectCurve={(edgeId, curve) => {
          const branchId = startBranchIdOfEdge(edgeId);
          if (branchId) useRouteDocStore.getState().setStartBranchCurve(branchId, curve);
          else if (overlay?.ownsEdge(edgeId)) overlay.onEdgeCurve?.(edgeId, curve);
          else useRouteDocStore.getState().setEdgeCurve(edgeId, curve);
        }}
        onClose={() => setEdgeMenu(null)}
      />
    </FlowCanvas>
  );
}
