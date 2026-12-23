import type { ReactNode } from 'react';
import type { FlowEdgeCurve, PublishWorkflowResult } from '@nodus/contracts';
import type { Connection, Edge, EdgeTypes, Node, NodeTypes, XYPosition } from '@xyflow/react';

/** Применяет локальный drag узла маршрута (двигая также узел старта за начальным статусом, если старт не закреплён вручную). */
export function applyRouteDragNodes(
  nodes: readonly Node[],
  drag: { id: string; position: XYPosition } | null,
  startNodeId: string,
  startPinned = false,
): readonly Node[] {
  if (!drag) return nodes;
  const dragged = nodes.find((n) => n.id === drag.id);
  const dx = dragged ? drag.position.x - dragged.position.x : 0;
  const dy = dragged ? drag.position.y - dragged.position.y : 0;
  const initialDragged =
    !startPinned && dragged?.type === 'status' && Boolean(dragged.data.isInitial);
  return nodes.map((n) => {
    if (n.id === drag.id) return { ...n, position: drag.position };
    if (initialDragged && n.id === startNodeId) {
      return { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } };
    }
    return n;
  });
}

/** Подмешивает занятые и выделенные порты связей внешнего слоя в узлы-статусы маршрута. */
export function mergeOverlayStagePorts(
  baseNodes: readonly Node[],
  overlay: Pick<RouteCanvasOverlay, 'stagePorts' | 'selectedStagePorts'>,
): Node[] {
  if (!overlay.stagePorts?.size && !overlay.selectedStagePorts?.size) return [...baseNodes];
  return baseNodes.map((n) => {
    if (n.type !== 'status') return n;
    const extraPorts = overlay.stagePorts?.get(n.id);
    const extraSelected = overlay.selectedStagePorts?.get(n.id);
    if (!extraPorts?.size && !extraSelected?.size) return n;
    const curPorts = (n.data.ports as string[] | undefined) ?? [];
    const curSelected = (n.data.selectedPorts as string[] | undefined) ?? [];
    return {
      ...n,
      data: {
        ...n.data,
        ports: extraPorts?.size ? [...new Set([...curPorts, ...extraPorts])] : curPorts,
        selectedPorts: extraSelected?.size
          ? [...new Set([...curSelected, ...extraSelected])]
          : curSelected,
      },
    };
  });
}

/**
 * Склеивает рёбра маршрута и внешнего слоя схемы проекта, при необходимости
 * подмешивая обработчик ПКМ по чипу подписи для рёбер внешнего слоя (#1389).
 */
export function mergeRouteCanvasEdges(
  baseEdges: readonly Edge[],
  overlay: Pick<RouteCanvasOverlay, 'edges' | 'decorateEdge'> | null | undefined,
  onOverlayEdgeContextMenu?: (edge: Edge, event: React.MouseEvent) => void,
): Edge[] {
  if (!overlay) return [...baseEdges];
  const decorated = overlay.decorateEdge ? baseEdges.map(overlay.decorateEdge) : baseEdges;
  const extraEdges = onOverlayEdgeContextMenu
    ? overlay.edges.map((edge) => ({
        ...edge,
        data: {
          ...edge.data,
          onContextMenu: (event: React.MouseEvent) => onOverlayEdgeContextMenu(edge, event),
        },
      }))
    : overlay.edges;
  return [...decorated, ...extraEdges];
}

/**
 * Контракт подключаемого слоя схемы проекта поверх единого холста `RouteEditor`
 * (ADR-0065 п. 4, #38 п. 1, I6 — композиция фич `automation` и `projects` строго в `app/`).
 *
 * Позволяет на одном `FlowCanvas` одновременно редактировать статусы/переходы проекта
 * и области папок, карточки работ, связи между ними и вехи переходов.
 */

/** Проблема внешнего слоя (схемы проекта) для объединённого чипа проблем бара. */
export interface RouteEditorOverlayProblem {
  id: string;
  severity: 'error' | 'warning';
  message: string;
  onSelect: () => void;
}

/** Граф и обработчики интерактивного слоя схемы на общем `FlowCanvas`. */
export interface RouteCanvasOverlay {
  extraNodeTypes: NodeTypes;
  extraEdgeTypes: EdgeTypes;
  nodes: readonly Node[];
  edges: readonly Edge[];
  /** Занятые порты статусов проекта от связей слоя схемы (чтобы кружки на статусах были залиты). */
  stagePorts?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Подсвеченные порты статусов проекта для текущей выделенной связи схемы. */
  selectedStagePorts?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Декорирует ребро маршрута (например, значком вехи `⚡`). */
  decorateEdge?: (edge: Edge) => Edge;
  /** Проверяет, принадлежит ли узел внешнему слою схемы (`area:*`, `card:*`). */
  ownsNode: (nodeId: string) => boolean;
  /** Проверяет, принадлежит ли ребро внешнему слою схемы (`edge:*`). */
  ownsEdge: (edgeId: string) => boolean;
  /** Начало перетаскивания узла слоя схемы — сразу выделяет узел. */
  onNodeDragStart?: (node: Node) => void;
  onNodeDrag?: (nodeId: string, pos: XYPosition) => void;
  onNodeDragStop?: (nodeId: string, pos: XYPosition) => void;
  /** Возвращает `true`, если клик по узлу обработан слоем схемы. */
  onNodeClick?: (node: Node) => boolean;
  onNodeDoubleClick?: (node: Node) => void;
  /** Контекстное меню ПКМ по узлу слоя схемы (`area:*`, `card:*`). */
  onNodeContextMenu?: (event: React.MouseEvent, node: Node) => void;
  /** Возвращает `true`, если клик по ребру обработан слоем схемы. */
  onEdgeClick?: (edge: Edge) => boolean;
  /** Возвращает текущий режим отображения связи внешнего слоя (`orthogonal`/`bezier`, #1389). */
  edgeCurveOf?: (edgeId: string) => FlowEdgeCurve;
  /** Переключает режим отображения связи внешнего слоя (`orthogonal`/`bezier`, #1389). */
  onEdgeCurve?: (edgeId: string, curve: FlowEdgeCurve) => void;
  /** Возвращает `true`, если соединение обработано слоем схемы (`card↔card`, `stage→card`, `card→stage`). */
  onConnect?: (connection: Connection) => boolean;
  /** Переподключение конца существующей связи схемы на другой порт/узел. */
  onReconnect?: (edge: Edge, connection: Connection) => boolean;
  /** Возвращает boolean для соединений с участием слоя схемы либо `null` — делегировать базовому маршруту. */
  isValidConnection?: (connection: Edge | Connection) => boolean | null;
  onDelete?: (removedNodes: readonly Node[], removedEdges: readonly Edge[]) => void;
  onClearSelection?: () => void;
}

/** Полный слой схемы проекта для `RouteEditor`: холст, бар, проблемы, инспектор, вехи и сохранение. */
export interface RouteEditorSchemeLayer {
  overlay: RouteCanvasOverlay;
  /** Дополнительные инструменты добавления в единый бар рамы (`+ Карточка`, `+ Связь`, `Области`). */
  extraTools?: ReactNode;
  /** Проблемы валидации схемы проекта для общего чипа проблем. */
  extraProblems?: readonly RouteEditorOverlayProblem[];
  /** Есть ли несохранённые правки в схеме проекта. */
  dirty: boolean;
  /** Идёт ли сейчас сохранение схемы проекта. */
  saving?: boolean;
  /** Правая панель-инспектор (когда выбран элемент слоя схемы: область, карточка или связь). */
  inspector?: ReactNode;
  /** Блок вехи («Применять сам» + сведённые связи) внутри `TransitionPanel` выбранного перехода. */
  renderTransitionExtra?: (transitionId: string) => ReactNode;
  /** Сохранение только схемы проекта (когда сам маршрут статусов не менялся). */
  onSaveSchemeOnly: () => void;
  /** Сохранение схемы проекта сразу после публикации маршрута статусов (с маппингом `new:*` → UUID). */
  onSaveAfterPublish: (result?: PublishWorkflowResult) => void;
  /** Сброс локальных правок схемы при нажатии «Сбросить» в баннере черновика. */
  onDiscardScheme?: () => void;
}
