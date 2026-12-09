import type { ProjectSchemeCard, ProjectSchemeDocument } from '@nodus/contracts';

import type { ProjectNodeRow } from '../project-nodes.repository.js';
import type { ProjectRow } from '../projects.repository.js';
import {
  collectEffectiveStartCards,
  collectStageTriggeredFolderCards,
} from './project-scheme-engine.helpers.js';
import { evaluateSchemeCondition } from './scheme-condition.helpers.js';
import { groupNodesByTreeNodeId } from './scheme-graph.helpers.js';

/** План создания одной задачи для карточки (стартовой или от текущего статуса проекта). */
export interface PlannedSchemeWorkJob {
  card: ProjectSchemeCard;
  folder: ProjectNodeRow | null;
  source: { kind: 'project' | 'node'; id: string };
  stepId: string;
  valueKey: string;
}

/**
 * Собирает список задач, которые должны создаться при старте проекта
 * (стартовые карточки уровня проекта и всех созданных папок).
 */
export function planProjectStartJobs(params: {
  project: ProjectRow;
  scheme: ProjectSchemeDocument;
  allNodes: readonly ProjectNodeRow[];
  projectValues: Readonly<Record<string, unknown>>;
  fieldIdByNumber: ReadonlyMap<number, string>;
}): PlannedSchemeWorkJob[] {
  const { project, scheme, allNodes, projectValues, fieldIdByNumber } = params;
  const nodesByTreeNodeId = groupNodesByTreeNodeId(allNodes);
  const areaById = new Map(scheme.areas.map((a) => [a.id, a] as const));
  const cards = collectEffectiveStartCards(
    scheme,
    projectValues,
    nodesByTreeNodeId,
    fieldIdByNumber,
  );
  const jobs: PlannedSchemeWorkJob[] = [];
  for (const card of cards) {
    if (card.areaId === null) {
      jobs.push({
        card,
        folder: null,
        source: { kind: 'project', id: project.id },
        stepId: 'start',
        valueKey: 'project',
      });
      continue;
    }
    const area = areaById.get(card.areaId);
    if (!area || !evaluateSchemeCondition(area.condition, projectValues, fieldIdByNumber)) continue;
    for (const folder of allNodes) {
      if (folder.treeNodeId !== area.treeNodeId) continue;
      jobs.push({
        card,
        folder,
        source: { kind: 'node', id: folder.id },
        stepId: 'start',
        valueKey: folder.id,
      });
    }
  }
  return jobs;
}

/**
 * Собирает список задач для вновь добавленных папок:
 * 1) стартовые карточки без входящих связей (`stepId: 'start'`);
 * 2) карточки со связью от текущего статуса проекта (`stepId: 'edge:<edgeId>'`,
 *    с теми же ключами дедупа, что и `ProjectSchemeTriggerService.onProjectStageChanged`).
 */
export function planFolderStartJobs(params: {
  project: ProjectRow;
  scheme: ProjectSchemeDocument;
  allNodes: readonly ProjectNodeRow[];
  newFolderIds: readonly string[];
  projectValues: Readonly<Record<string, unknown>>;
  fieldIdByNumber: ReadonlyMap<number, string>;
}): PlannedSchemeWorkJob[] {
  const { project, scheme, allNodes, newFolderIds, projectValues, fieldIdByNumber } = params;
  const newSet = new Set(newFolderIds);
  const newFolders = allNodes.filter((n) => newSet.has(n.id) && n.treeNodeId !== null);
  if (newFolders.length === 0) return [];

  const areaById = new Map(scheme.areas.map((a) => [a.id, a] as const));
  const nodesByTreeNodeId = groupNodesByTreeNodeId(allNodes);
  const startCards = collectEffectiveStartCards(
    scheme,
    projectValues,
    nodesByTreeNodeId,
    fieldIdByNumber,
  ).filter((c) => c.areaId !== null);
  const stageCards = collectStageTriggeredFolderCards(
    scheme,
    project.stageId,
    projectValues,
    nodesByTreeNodeId,
    fieldIdByNumber,
  );
  if (startCards.length === 0 && stageCards.length === 0) return [];

  const jobs: PlannedSchemeWorkJob[] = [];
  for (const folder of newFolders) {
    for (const card of startCards) {
      const area = card.areaId ? areaById.get(card.areaId) : undefined;
      if (!area || area.treeNodeId !== folder.treeNodeId) continue;
      if (!evaluateSchemeCondition(area.condition, projectValues, fieldIdByNumber)) continue;
      jobs.push({
        card,
        folder,
        source: { kind: 'node', id: folder.id },
        stepId: 'start',
        valueKey: folder.id,
      });
    }
    for (const { edgeId, card } of stageCards) {
      const area = card.areaId ? areaById.get(card.areaId) : undefined;
      if (!area || area.treeNodeId !== folder.treeNodeId) continue;
      if (!evaluateSchemeCondition(area.condition, projectValues, fieldIdByNumber)) continue;
      jobs.push({
        card,
        folder,
        source: { kind: 'project', id: project.id },
        stepId: `edge:${edgeId}`,
        valueKey: `${folder.id}:${project.id}`,
      });
    }
  }
  return jobs;
}
