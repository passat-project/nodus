import type {
  ProjectDetail,
  StageColor,
  TransitionWindowAccess,
  WorkflowRule,
  WorkflowTransition,
} from '@nodus/contracts';
import { splitTransitionBlockers } from '@nodus/contracts';
import { orthPath, pathLength, snapPx, type NodeEdgePoint } from '@nodus/ui/components/node-edge';

/** Права окна по умолчанию для локальной схемы маршрута активного проекта (#1453). */
const DEFAULT_PROJECT_WINDOW_ACCESS: TransitionWindowAccess = {
  canEdit: true,
  canLogTime: false,
  canCheck: false,
};

/** Размеры и отступы локальной центрированной схемы маршрута (#856).
 *  Ширина каждой колонки подстраивается под длину названий её этапов (до 250 px),
 *  а сверхдлинные (30–40 символов) переносятся в 2 строки — названия статусов
 *  никогда не обрезаются многоточием. */
const MIN_COL_W = 148;
const MAX_COL_W = 250;
const NODE_H_SINGLE = 40;
const NODE_H_MULTI = 56;
const CHAR_W_PX = 8.8;
const NODE_CHROME_PX = 52;
const LOCK_EXTRA_PX = 22;
const COL_GAP = 52;
const ROW_GAP = 14;
const PAD_X = 24;
const PAD_Y = 26;
const ELBOW_R = 10;

/** Узел локальной схемы вокруг текущего этапа проекта. */
export interface RouteGraphNode {
  id: string;
  name: string;
  color: StageColor;
  role: 'current' | 'back' | 'forward';
  /** Все переходы в этот узел заблокированы гейтом. */
  allBlocked: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

/** Ортогональная связь от текущего узла к целевому (направление строго
 *  `current -> target`, чтобы импульс всегда бежал от центра к цели). */
export interface RouteGraphEdge {
  key: string;
  fromId: string;
  toId: string;
  transitionIds: string[];
  side: 'left' | 'right';
  allBlocked: boolean;
  points: NodeEdgePoint[];
  d: string;
  length: number;
  start: NodeEdgePoint;
  end: NodeEdgePoint;
}

/** Готовая геометрия локальной схемы маршрута. */
export interface RouteGraphGeometry {
  width: number;
  height: number;
  nodes: RouteGraphNode[];
  edges: RouteGraphEdge[];
}

interface TargetGroup {
  id: string;
  name: string;
  color: StageColor;
  order: number;
  side: 'left' | 'right';
  transitionIds: string[];
  allBlocked: boolean;
}

/** Оценивает комфортную однострочную ширину узла с учётом точки, отступов и замка. */
function estimateNodeWidth(name: string, hasLock: boolean): number {
  return Math.ceil(name.length * CHAR_W_PX + NODE_CHROME_PX + (hasLock ? LOCK_EXTRA_PX : 0));
}

/** Подбирает ширину колонки по самому длинному этапу в пределах `[MIN_COL_W, MAX_COL_W]`. */
function columnWidthOf(items: readonly { name: string; allBlocked: boolean }[]): number {
  if (items.length === 0) return 0;
  const maxEst = Math.max(...items.map((item) => estimateNodeWidth(item.name, item.allBlocked)));
  return Math.max(MIN_COL_W, Math.min(MAX_COL_W, maxEst));
}

/** Высота узла: 1 строка (40 px) или 2 строки (56 px), если название шире колонки. */
function nodeHeightFor(name: string, hasLock: boolean, colW: number): number {
  return estimateNodeWidth(name, hasLock) > colW ? NODE_H_MULTI : NODE_H_SINGLE;
}

/** Суммарная высота колонки с учётом индивидуальных высот её узлов. */
function columnHeightOf(heights: readonly number[]): number {
  if (heights.length === 0) return 0;
  return heights.reduce((sum, h) => sum + h, 0) + (heights.length - 1) * ROW_GAP;
}

/**
 * Строит чистую локальную схему маршрута с нуля вокруг текущего этапа (#856):
 * - не зависит от раскладки канваса «Автоматизации» и чужих связей;
 * - группирует доступные переходы на «возвраты» (слева, `toStageOrder < current.order`)
 *   и «следующие» (справа, `toStageOrder >= current.order`);
 * - ширина колонок подстраивается под полные названия статусов без обрезания,
 *   идеальные ортогональные ветки от центрального узла без пересечений.
 */
export function buildLocalRouteGeometry(
  current: ProjectDetail['stage'],
  transitions: readonly WorkflowTransition[],
  access: TransitionWindowAccess = DEFAULT_PROJECT_WINDOW_ACCESS,
): RouteGraphGeometry {
  const targetMap = new Map<string, TargetGroup>();
  for (const tr of transitions) {
    if (tr.toStageId === current.id) continue;
    // Вводные гейты (поля), которые актор может дозаполнить в окне, не ставят
    // замок и пунктир на узле маршрута (#1453).
    const blocked = splitTransitionBlockers(tr.blockedBy, access).external.length > 0;
    const side: 'left' | 'right' = tr.toStageOrder < current.order ? 'left' : 'right';
    const existing = targetMap.get(tr.toStageId);
    if (existing) {
      existing.transitionIds.push(tr.id);
      existing.allBlocked = existing.allBlocked && blocked;
    } else {
      targetMap.set(tr.toStageId, {
        id: tr.toStageId,
        name: tr.toStageName,
        color: tr.toStageColor,
        order: tr.toStageOrder,
        side,
        transitionIds: [tr.id],
        allBlocked: blocked,
      });
    }
  }

  const leftTargets = [...targetMap.values()]
    .filter((t) => t.side === 'left')
    .sort((a, b) => a.order - b.order);
  const rightTargets = [...targetMap.values()]
    .filter((t) => t.side === 'right')
    .sort((a, b) => a.order - b.order);

  const leftW = columnWidthOf(leftTargets);
  const currentW = columnWidthOf([{ name: current.name, allBlocked: false }]);
  const rightW = columnWidthOf(rightTargets);

  const leftHeights = leftTargets.map((t) => nodeHeightFor(t.name, t.allBlocked, leftW));
  const currentH = nodeHeightFor(current.name, false, currentW);
  const rightHeights = rightTargets.map((t) => nodeHeightFor(t.name, t.allBlocked, rightW));

  const contentH = Math.max(currentH, columnHeightOf(leftHeights), columnHeightOf(rightHeights));
  const height = Math.max(136, PAD_Y * 2 + contentH);
  const centerY = height / 2;

  let cursorX = PAD_X;
  const leftX = cursorX;
  if (leftW > 0) cursorX += leftW + COL_GAP;
  const currentX = cursorX;
  cursorX += currentW;
  const rightX = cursorX + COL_GAP;
  if (rightW > 0) cursorX += COL_GAP + rightW;
  const width = cursorX + PAD_X;

  const currentNode: RouteGraphNode = {
    id: current.id,
    name: current.name,
    color: current.color,
    role: 'current',
    allBlocked: false,
    x: Math.round(currentX),
    y: Math.round(centerY - currentH / 2),
    w: currentW,
    h: currentH,
    cx: Math.round(currentX) + currentW / 2,
    cy: Math.round(centerY),
  };

  const nodes: RouteGraphNode[] = [currentNode];
  const edges: RouteGraphEdge[] = [];

  const placeColumn = (
    targets: TargetGroup[],
    heights: number[],
    x: number,
    w: number,
    side: 'left' | 'right',
  ) => {
    if (targets.length === 0) return;
    let yCursor = Math.round(centerY - columnHeightOf(heights) / 2);

    targets.forEach((target, index) => {
      const h = heights[index]!;
      const y = yCursor;
      yCursor += h + ROW_GAP;

      const node: RouteGraphNode = {
        id: target.id,
        name: target.name,
        color: target.color,
        role: side === 'left' ? 'back' : 'forward',
        allBlocked: target.allBlocked,
        x: Math.round(x),
        y,
        w,
        h,
        cx: Math.round(x) + w / 2,
        cy: y + h / 2,
      };
      nodes.push(node);

      // Путь всегда начинается в порту центрального узла и заканчивается
      // в порту целевого узла — импульс бежит от «Сейчас» к целевому этапу.
      const x1 = snapPx(side === 'right' ? currentNode.x + currentNode.w : currentNode.x);
      const y1 = snapPx(currentNode.cy);
      const x2 = snapPx(side === 'right' ? node.x : node.x + node.w);
      const y2 = snapPx(node.cy);

      const points: NodeEdgePoint[] =
        Math.abs(y1 - y2) < 1
          ? [
              { x: x1, y: y1 },
              { x: x2, y: y2 },
            ]
          : [
              { x: x1, y: y1 },
              { x: snapPx((x1 + x2) / 2), y: y1 },
              { x: snapPx((x1 + x2) / 2), y: y2 },
              { x: x2, y: y2 },
            ];

      edges.push({
        key: `${current.id}->${target.id}`,
        fromId: current.id,
        toId: target.id,
        transitionIds: target.transitionIds,
        side,
        allBlocked: target.allBlocked,
        points,
        d: orthPath(points, ELBOW_R),
        length: pathLength(points),
        start: points[0]!,
        end: points[points.length - 1]!,
      });
    });
  };

  placeColumn(leftTargets, leftHeights, leftX, leftW, 'left');
  placeColumn(rightTargets, rightHeights, rightX, rightW, 'right');

  return { width, height, nodes, edges };
}

/** Собирает названия включённых автоправил маршрута, которые могут сами
 *  выполнить данный переход для самого проекта (`target.subject.kind === 'self'`). */
export function autoRuleNamesForTransition(
  rules: readonly WorkflowRule[] | undefined,
  transitionId: string,
): string[] {
  if (!rules || rules.length === 0) return [];
  const names: string[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const triggersThis = rule.steps.some(
      (step) =>
        step.kind === 'transition' &&
        step.target.subject.kind === 'self' &&
        step.to.kind === 'button' &&
        step.to.transitionId === transitionId,
    );
    if (triggersThis) {
      names.push(rule.name.trim() || rule.id);
    }
  }
  return names;
}
