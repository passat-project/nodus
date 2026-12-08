import type {
  ProjectFolderTree,
  ProjectSchemeCard,
  ProjectSchemeDocument,
  ProjectSchemeEdge,
} from '@nodus/contracts';

import type { ProjectSchemeTaskRow } from '../../tasks/ports/task-origin-reader.port.js';
import { evaluateSchemeCondition } from './scheme-condition.helpers.js';

/** Минимальное представление папки проекта для расчётов графа и LCA схемы (#38). */
export interface SchemeProjectNodeLike {
  id: string;
  parentId: string | null;
  treeNodeId: string | null;
  kindId: string;
  name: string;
  customFields?: unknown;
}

/**
 * Прибавляет `workdays` рабочих дней (Пн–Пт) к исходной дате (#38 п.2).
 * Часы и минуты сохраняются; если `workdays <= 0`, возвращается копия исходной даты.
 */
export function addWorkdays(from: Date, workdays: number): Date {
  const result = new Date(from.getTime());
  let remaining = Math.max(0, Math.floor(workdays));
  while (remaining > 0) {
    result.setUTCDate(result.getUTCDate() + 1);
    const day = result.getUTCDay();
    if (day !== 0 && day !== 6) remaining -= 1;
  }
  return result;
}

/** Группирует папки проекта по `treeNodeId`. */
export function groupNodesByTreeNodeId(
  nodes: readonly SchemeProjectNodeLike[],
): Map<string, SchemeProjectNodeLike[]> {
  const map = new Map<string, SchemeProjectNodeLike[]>();
  for (const node of nodes) {
    if (!node.treeNodeId) continue;
    const list = map.get(node.treeNodeId) ?? [];
    list.push(node);
    map.set(node.treeNodeId, list);
  }
  return map;
}

/** Проверяет, активна ли область схемы для проекта (условие выполнено и есть папки области). */
export function isSchemeAreaActive(
  scheme: ProjectSchemeDocument,
  areaId: string,
  projectValues: Readonly<Record<string, unknown>>,
  nodesByTreeNodeId: ReadonlyMap<string, readonly SchemeProjectNodeLike[]>,
  fieldIdByNumber?: ReadonlyMap<number, string>,
): boolean {
  const area = scheme.areas.find((a) => a.id === areaId);
  if (!area) return false;
  if (!evaluateSchemeCondition(area.condition, projectValues, fieldIdByNumber)) return false;
  return (nodesByTreeNodeId.get(area.treeNodeId)?.length ?? 0) > 0;
}

/** Проверяет, активна ли карточка работы для проекта (включена, условие и её область активны). */
export function isSchemeCardActive(
  scheme: ProjectSchemeDocument,
  card: ProjectSchemeCard,
  projectValues: Readonly<Record<string, unknown>>,
  nodesByTreeNodeId: ReadonlyMap<string, readonly SchemeProjectNodeLike[]>,
  fieldIdByNumber?: ReadonlyMap<number, string>,
): boolean {
  if (card.enabled === false) return false;
  if (!evaluateSchemeCondition(card.condition, projectValues, fieldIdByNumber)) return false;
  if (card.areaId === null) return true;
  return isSchemeAreaActive(scheme, card.areaId, projectValues, nodesByTreeNodeId, fieldIdByNumber);
}

/**
 * Находит ближайшего общего предка (LCA) двух узлов дерева папок `folderTree` (#38 п.10).
 * Возвращает `treeNodeId` общего предка или `null`, если общий предок — корень проекта.
 */
export function findLcaTreeNodeId(
  folderTree: ProjectFolderTree | null | undefined,
  treeNodeIdA: string | null,
  treeNodeIdB: string | null,
): string | null {
  if (!folderTree || !treeNodeIdA || !treeNodeIdB) return null;
  const parentById = new Map(folderTree.map((n) => [n.id, n.parentId] as const));
  const ancestorsA = new Set<string>();
  let curr: string | null = treeNodeIdA;
  let guard = 0;
  while (curr && guard < 32) {
    ancestorsA.add(curr);
    curr = parentById.get(curr) ?? null;
    guard += 1;
  }
  curr = treeNodeIdB;
  guard = 0;
  while (curr && guard < 32) {
    if (ancestorsA.has(curr)) return curr;
    curr = parentById.get(curr) ?? null;
    guard += 1;
  }
  return null;
}

/**
 * Вычисляет целевые папки проекта для области `targetTreeNodeId` в пределах ближайшей
 * общей папки с `sourceFolderId` (#38 п.10):
 * - если `sourceFolderId === null` (источник на уровне проекта) — все папки целевой области;
 * - иначе поднимаемся от `sourceFolderId` к предку LCA-уровня и берём все папки целевой
 *   области внутри этого поддерева.
 */
export function resolveScopedTargetFolders(params: {
  folderTree: ProjectFolderTree | null | undefined;
  allNodes: readonly SchemeProjectNodeLike[];
  sourceFolderId: string | null;
  targetTreeNodeId: string | null;
}): SchemeProjectNodeLike[] {
  const { folderTree, allNodes, sourceFolderId, targetTreeNodeId } = params;
  if (!targetTreeNodeId) return [];
  const targets = allNodes.filter((n) => n.treeNodeId === targetTreeNodeId);
  if (!sourceFolderId || targets.length === 0) return targets;

  const byId = new Map(allNodes.map((n) => [n.id, n] as const));
  const sourceNode = byId.get(sourceFolderId);
  if (!sourceNode?.treeNodeId) return targets;
  if (sourceNode.treeNodeId === targetTreeNodeId) return [sourceNode];

  const lcaTreeNodeId = findLcaTreeNodeId(folderTree, sourceNode.treeNodeId, targetTreeNodeId);
  if (!lcaTreeNodeId) return targets;

  // Находим реального предка `sourceNode`, чей `treeNodeId === lcaTreeNodeId`.
  let lcaRealNode: SchemeProjectNodeLike | undefined = sourceNode;
  let guard = 0;
  while (lcaRealNode && lcaRealNode.treeNodeId !== lcaTreeNodeId && guard < 32) {
    lcaRealNode = lcaRealNode.parentId ? byId.get(lcaRealNode.parentId) : undefined;
    guard += 1;
  }
  if (!lcaRealNode) return targets;

  // Оставляем только целевые папки, у которых `lcaRealNode.id` в цепочке предков (или сама папка).
  return targets.filter((candidate) => {
    let curr: SchemeProjectNodeLike | undefined = candidate;
    let d = 0;
    while (curr && d < 32) {
      if (curr.id === lcaRealNode!.id) return true;
      curr = curr.parentId ? byId.get(curr.parentId) : undefined;
      d += 1;
    }
    return false;
  });
}

/**
 * Прозрачность выключенных карточек и областей (#38 п.11):
 * возвращает эффективные цели (активные карточки или вехи), до которых доходит
 * исходящая связь `edge` (проходя сквозь выключенные карточки с защитой от циклов).
 */
export function resolveTransparentTargets(params: {
  scheme: ProjectSchemeDocument;
  edge: ProjectSchemeEdge;
  projectValues: Readonly<Record<string, unknown>>;
  nodesByTreeNodeId: ReadonlyMap<string, readonly SchemeProjectNodeLike[]>;
  fieldIdByNumber?: ReadonlyMap<number, string>;
}): { targetCardIds: string[]; targetMilestoneTransitionIds: string[] } {
  const { scheme, edge, projectValues, nodesByTreeNodeId, fieldIdByNumber } = params;
  const cardById = new Map(scheme.cards.map((c) => [c.id, c] as const));
  const targetCardIds = new Set<string>();
  const targetMilestoneTransitionIds = new Set<string>();
  const visitedCards = new Set<string>();

  const visitEdge = (current: ProjectSchemeEdge): void => {
    if (current.enabled === false) return;
    if (current.target.kind === 'project_transition') {
      targetMilestoneTransitionIds.add(current.target.transitionId);
      return;
    }
    const cardId = current.target.cardId;
    if (visitedCards.has(cardId)) return;
    visitedCards.add(cardId);
    const card = cardById.get(cardId);
    if (!card) return;
    if (isSchemeCardActive(scheme, card, projectValues, nodesByTreeNodeId, fieldIdByNumber)) {
      targetCardIds.add(card.id);
      return;
    }
    // Карточка/область выключена → прозрачна: продолжаем во все её исходящие связи «сама».
    for (const nextEdge of scheme.edges) {
      if (
        nextEdge.enabled !== false &&
        nextEdge.mode === 'auto' &&
        nextEdge.source.kind === 'card' &&
        nextEdge.source.cardId === card.id
      ) {
        visitEdge(nextEdge);
      }
    }
  };

  visitEdge(edge);
  return {
    targetCardIds: [...targetCardIds],
    targetMilestoneTransitionIds: [...targetMilestoneTransitionIds],
  };
}

/**
 * Определяет, какой карточке схемы соответствует задача (#38 п.5):
 * 1. Если задача создана схемой (`originCardId`), возвращаем её `originCardId`.
 * 2. Иначе (создана вручную или действием папки) — если в области папки этой задачи
 *    (или на уровне проекта при `nodeId === null`) есть ровно одна карточка того же `typeId`,
 *    задача считается работой этой карточки.
 */
export function resolveTaskSchemeCardId(
  scheme: ProjectSchemeDocument,
  task: Pick<ProjectSchemeTaskRow, 'typeId' | 'nodeId' | 'originCardId' | 'confidential'>,
  nodesById: ReadonlyMap<string, SchemeProjectNodeLike>,
): string | null {
  if (task.originCardId) {
    return scheme.cards.some((c) => c.id === task.originCardId) ? task.originCardId : null;
  }
  // Конфиденциальные задачи, не созданные самой схемой, не сопоставляются по `typeId` (защита от утечки).
  if (task.confidential) return null;
  const treeNodeId = task.nodeId ? (nodesById.get(task.nodeId)?.treeNodeId ?? null) : null;
  const matchingAreaIds = treeNodeId
    ? new Set(scheme.areas.filter((a) => a.treeNodeId === treeNodeId).map((a) => a.id))
    : null;
  const candidates = scheme.cards.filter((card) => {
    if (card.typeId !== task.typeId) return false;
    if (matchingAreaIds) return card.areaId !== null && matchingAreaIds.has(card.areaId);
    return card.areaId === null;
  });
  return candidates.length === 1 ? candidates[0]!.id : null;
}

/**
 * Вычисляет `firedCardIds` (сработавшие хотя бы раз — нельзя удалять) и `completedCardIds`
 * (сработавшие для всех существующих папок своей области — серые, #38 п.15).
 */
export function computeSchemeCardProgress(
  scheme: ProjectSchemeDocument,
  tasks: readonly ProjectSchemeTaskRow[],
  nodes: readonly SchemeProjectNodeLike[],
): { firedCardIds: string[]; completedCardIds: string[] } {
  const nodesById = new Map(nodes.map((n) => [n.id, n] as const));
  const nodesByTreeNodeId = groupNodesByTreeNodeId(nodes);
  const foldersByCard = new Map<string, Set<string | null>>();

  for (const task of tasks) {
    const cardId = resolveTaskSchemeCardId(scheme, task, nodesById);
    if (!cardId) continue;
    const set = foldersByCard.get(cardId) ?? new Set<string | null>();
    set.add(task.nodeId);
    foldersByCard.set(cardId, set);
  }

  const firedCardIds: string[] = [];
  const completedCardIds: string[] = [];
  const areaById = new Map(scheme.areas.map((a) => [a.id, a] as const));

  for (const card of scheme.cards) {
    const firedFolders = foldersByCard.get(card.id);
    if (!firedFolders || firedFolders.size === 0) continue;
    firedCardIds.push(card.id);
    if (card.areaId === null) {
      // Работа уровня проекта — сработала один раз → пройдена.
      completedCardIds.push(card.id);
      continue;
    }
    const area = areaById.get(card.areaId);
    if (!area) continue;
    const areaNodes = nodesByTreeNodeId.get(area.treeNodeId) ?? [];
    if (areaNodes.length > 0 && areaNodes.every((n) => firedFolders.has(n.id))) {
      completedCardIds.push(card.id);
    }
  }

  return { firedCardIds, completedCardIds };
}

/** Проверяет, имеет ли карточка активные входящие связи (если нет — она стартовая). */
export function isStartSchemeCard(scheme: ProjectSchemeDocument, card: ProjectSchemeCard): boolean {
  if (card.enabled === false || card.createdBy !== 'scheme') return false;
  return !scheme.edges.some(
    (edge) =>
      edge.enabled !== false && edge.target.kind === 'card' && edge.target.cardId === card.id,
  );
}
