import type { FolderTreeNode } from './folder-tree.schemas.js';
import type {
  ProjectSchemeArea,
  ProjectSchemeCard,
  ProjectSchemeDocument,
  ProjectSchemeEdge,
} from './project-scheme.schemas.js';
import {
  collectFieldIdsFromUnknown,
  type ProjectSchemeProblem,
  type ProjectSchemeProblemCode,
  type ProjectSchemeValidationFacts,
} from './project-scheme-check.js';

/**
 * Проверка связей и поиск циклов авто-связей схемы проекта (#38 п.18).
 * Вынесено из `project-scheme-check.ts` для соблюдения I5 (≤ 300 строк).
 */

/** Добавляет ошибку уровня `edge` в список проблем. */
function edgeError(
  problems: ProjectSchemeProblem[],
  edgeId: string,
  code: ProjectSchemeProblemCode,
): void {
  problems.push({ code, severity: 'error', elementKind: 'edge', elementId: edgeId });
}

/**
 * Ищет циклы из активных авто-связей среди карточек, статусов проекта
 * и автоматических вех (DFS с 3 цветами, #38 п.18, защита от DoS-зацикливания).
 */
export function checkAutoCycles(
  scheme: ProjectSchemeDocument,
  facts: ProjectSchemeValidationFacts,
  problems: ProjectSchemeProblem[],
): void {
  const adj = new Map<string, { edgeId: string; toNode: string }[]>();
  const addEdge = (fromNode: string, toNode: string, edgeId: string): void => {
    const list = adj.get(fromNode) ?? [];
    list.push({ edgeId, toNode });
    adj.set(fromNode, list);
  };

  // Авто-связи между карточками, статусами проекта и переходами-вехами.
  const autoMilestoneIds = new Set(
    scheme.milestones.filter((m) => m.autoApply).map((m) => m.transitionId),
  );
  const transitionById = new Map(facts.projectTransitions.map((t) => [t.id, t] as const));

  for (const edge of scheme.edges) {
    if (!edge.enabled || edge.mode !== 'auto') continue;
    const fromNode =
      edge.source.kind === 'card'
        ? `card:${edge.source.cardId}`
        : edge.source.kind === 'project_stage'
          ? `stage:${edge.source.stageId}`
          : null;
    if (!fromNode) continue;

    if (edge.target.kind === 'card') {
      addEdge(fromNode, `card:${edge.target.cardId}`, edge.id);
    } else if (edge.target.kind === 'project_transition') {
      const tr = transitionById.get(edge.target.transitionId);
      if (tr && autoMilestoneIds.has(tr.id)) {
        addEdge(fromNode, `stage:${tr.toStageId}`, edge.id);
        if (tr.fromStageId) {
          // Если у перехода-вехи задан исходный статус, сам переход также связывает fromStage → toStage.
          addEdge(`stage:${tr.fromStageId}`, `stage:${tr.toStageId}`, edge.id);
        }
      }
    }
  }

  // Также проверяем прямые циклы авто-вех между статусами (включая глобальные переходы `fromStageId === null`).
  for (const milestone of scheme.milestones) {
    if (!milestone.autoApply) continue;
    const tr = transitionById.get(milestone.transitionId);
    if (!tr) continue;
    const incoming = scheme.edges.find(
      (e) =>
        e.enabled &&
        e.mode === 'auto' &&
        e.target.kind === 'project_transition' &&
        e.target.transitionId === milestone.transitionId,
    );
    if (!incoming) continue;
    if (tr.fromStageId) {
      addEdge(`stage:${tr.fromStageId}`, `stage:${tr.toStageId}`, incoming.id);
    } else {
      for (const stage of facts.projectStages) {
        if (stage.id !== tr.toStageId) {
          addEdge(`stage:${stage.id}`, `stage:${tr.toStageId}`, incoming.id);
        }
      }
    }
  }

  // 0 = не посещена, 1 = в текущем стеке обхода, 2 = завершена.
  const state = new Map<string, number>();
  const reportedEdges = new Set<string>();

  const dfs = (nodeId: string): void => {
    state.set(nodeId, 1);
    for (const next of adj.get(nodeId) ?? []) {
      const nextState = state.get(next.toNode) ?? 0;
      if (nextState === 1) {
        if (!reportedEdges.has(next.edgeId)) {
          reportedEdges.add(next.edgeId);
          edgeError(problems, next.edgeId, 'auto_edge_cycle');
        }
      } else if (nextState === 0) {
        dfs(next.toNode);
      }
    }
    state.set(nodeId, 2);
  };

  for (const nodeId of adj.keys()) {
    if ((state.get(nodeId) ?? 0) === 0) dfs(nodeId);
  }
}

/** Проверяет одну связь схемы: существование источника, цели, статуса/кнопки и соответствие режима. */
export function checkSchemeEdge(params: {
  edge: ProjectSchemeEdge;
  facts: ProjectSchemeValidationFacts;
  treeById: ReadonlyMap<string, FolderTreeNode>;
  areaById: ReadonlyMap<string, ProjectSchemeArea>;
  cardById: ReadonlyMap<string, ProjectSchemeCard>;
  projectStageIds: ReadonlySet<string>;
  projectTransitionIds: ReadonlySet<string>;
  problems: ProjectSchemeProblem[];
}): void {
  const {
    edge,
    facts,
    treeById,
    areaById,
    cardById,
    projectStageIds,
    projectTransitionIds,
    problems,
  } = params;

  if (edge.target.kind === 'card' && !cardById.has(edge.target.cardId)) {
    edgeError(problems, edge.id, 'missing_card');
  }
  if (edge.target.kind === 'project_transition') {
    if (!projectTransitionIds.has(edge.target.transitionId)) {
      edgeError(problems, edge.id, 'missing_transition');
    }
    // Веха собирает только автоматические связи (ADR-0065 п.8).
    if (edge.mode !== 'auto') edgeError(problems, edge.id, 'invalid_edge_mode');
  }

  switch (edge.source.kind) {
    case 'project_stage':
      if (!projectStageIds.has(edge.source.stageId)) {
        edgeError(problems, edge.id, 'missing_source_stage');
      }
      if (edge.mode !== 'auto') edgeError(problems, edge.id, 'invalid_edge_mode');
      break;
    case 'project_transition':
      if (!projectTransitionIds.has(edge.source.transitionId)) {
        edgeError(problems, edge.id, 'missing_source_button');
      }
      if (edge.mode !== 'by_button') edgeError(problems, edge.id, 'invalid_edge_mode');
      break;
    case 'project_action':
      if (facts.projectActionIds && !facts.projectActionIds.has(edge.source.actionId)) {
        edgeError(problems, edge.id, 'missing_source_button');
      }
      if (edge.mode !== 'by_button') edgeError(problems, edge.id, 'invalid_edge_mode');
      break;
    case 'folder_action': {
      const area = areaById.get(edge.source.areaId);
      const treeNode = area ? treeById.get(area.treeNodeId) : null;
      if (!area || !treeNode) {
        edgeError(problems, edge.id, 'missing_area');
      } else if (
        facts.folderActionIdsByKind &&
        !facts.folderActionIdsByKind.get(treeNode.kindId)?.has(edge.source.actionId)
      ) {
        edgeError(problems, edge.id, 'missing_source_button');
      }
      if (edge.mode !== 'by_button') edgeError(problems, edge.id, 'invalid_edge_mode');
      break;
    }
    case 'card': {
      const sourceCard = cardById.get(edge.source.cardId);
      if (!sourceCard) {
        edgeError(problems, edge.id, 'missing_card');
        break;
      }
      const typeFacts = facts.taskTypes.get(sourceCard.typeId);
      const { trigger } = edge.source;
      if (trigger === 'stage_reached' || trigger === 'stage_at_least') {
        if (!edge.source.stageId || (typeFacts && !typeFacts.stageIds.has(edge.source.stageId))) {
          edgeError(problems, edge.id, 'missing_source_stage');
        }
        if (edge.mode !== 'auto') edgeError(problems, edge.id, 'invalid_edge_mode');
      } else if (trigger === 'button') {
        if (
          !edge.source.transitionId ||
          (typeFacts && !typeFacts.transitionIds.has(edge.source.transitionId))
        ) {
          edgeError(problems, edge.id, 'missing_source_button');
        }
        if (edge.mode !== 'by_button') edgeError(problems, edge.id, 'invalid_edge_mode');
      } else if (trigger === 'action') {
        if (
          !edge.source.actionId ||
          (typeFacts && !typeFacts.actionIds.has(edge.source.actionId))
        ) {
          edgeError(problems, edge.id, 'missing_source_button');
        }
        if (edge.mode !== 'by_button') edgeError(problems, edge.id, 'invalid_edge_mode');
      } else if (trigger === 'completed') {
        if (edge.mode !== 'auto') edgeError(problems, edge.id, 'invalid_edge_mode');
      } else if (trigger === 'field_changed') {
        const fk = edge.source.fieldKey;
        if (!fk || (fk.startsWith('cf.') && !facts.activeFieldIds.has(fk.slice(3)))) {
          edgeError(problems, edge.id, 'missing_field');
        }
        if (edge.mode !== 'auto') edgeError(problems, edge.id, 'invalid_edge_mode');
      }
      if (edge.source.condition) {
        const condFields = new Set<string>();
        collectFieldIdsFromUnknown(edge.source.condition, condFields);
        for (const fieldId of condFields) {
          if (!facts.activeFieldIds.has(fieldId)) {
            edgeError(problems, edge.id, 'missing_field');
            break;
          }
        }
      }
      break;
    }
  }
}
