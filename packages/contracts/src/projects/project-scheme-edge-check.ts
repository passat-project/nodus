import type { FolderTreeNode } from './folder-tree.schemas.js';
import type {
  ProjectSchemeArea,
  ProjectSchemeCard,
  ProjectSchemeDocument,
  ProjectSchemeEdge,
} from './project-scheme.schemas.js';
import type { ProjectSchemeProblem, ProjectSchemeValidationFacts } from './project-scheme-check.js';

/**
 * Проверка связей и поиск циклов авто-связей схемы проекта (#38 п.18).
 * Вынесено из `project-scheme-check.ts` для соблюдения I5 (≤ 300 строк).
 */

/** Ищет циклы из активных связей режима `auto` среди карточек (DFS с 3 цветами). */
export function checkAutoCycles(
  scheme: ProjectSchemeDocument,
  problems: ProjectSchemeProblem[],
): void {
  const adj = new Map<string, { edgeId: string; toCardId: string }[]>();
  for (const edge of scheme.edges) {
    if (!edge.enabled || edge.mode !== 'auto') continue;
    if (edge.source.kind !== 'card' || edge.target.kind !== 'card') continue;
    const list = adj.get(edge.source.cardId) ?? [];
    list.push({ edgeId: edge.id, toCardId: edge.target.cardId });
    adj.set(edge.source.cardId, list);
  }

  // 0 = не посещена, 1 = в текущем стеке обхода, 2 = завершена.
  const state = new Map<string, number>();
  const reportedEdges = new Set<string>();

  const dfs = (cardId: string): void => {
    state.set(cardId, 1);
    for (const next of adj.get(cardId) ?? []) {
      const nextState = state.get(next.toCardId) ?? 0;
      if (nextState === 1) {
        if (!reportedEdges.has(next.edgeId)) {
          reportedEdges.add(next.edgeId);
          problems.push({
            code: 'auto_edge_cycle',
            severity: 'error',
            elementKind: 'edge',
            elementId: next.edgeId,
          });
        }
      } else if (nextState === 0) {
        dfs(next.toCardId);
      }
    }
    state.set(cardId, 2);
  };

  for (const card of scheme.cards) {
    if ((state.get(card.id) ?? 0) === 0) {
      dfs(card.id);
    }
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
    problems.push({
      code: 'missing_card',
      severity: 'error',
      elementKind: 'edge',
      elementId: edge.id,
    });
  }
  if (
    edge.target.kind === 'project_transition' &&
    !projectTransitionIds.has(edge.target.transitionId)
  ) {
    problems.push({
      code: 'missing_transition',
      severity: 'error',
      elementKind: 'edge',
      elementId: edge.id,
    });
  }

  switch (edge.source.kind) {
    case 'project_stage':
      if (!projectStageIds.has(edge.source.stageId)) {
        problems.push({
          code: 'missing_source_stage',
          severity: 'error',
          elementKind: 'edge',
          elementId: edge.id,
        });
      }
      if (edge.mode !== 'auto') {
        problems.push({
          code: 'invalid_edge_mode',
          severity: 'error',
          elementKind: 'edge',
          elementId: edge.id,
        });
      }
      break;
    case 'project_transition':
      if (!projectTransitionIds.has(edge.source.transitionId)) {
        problems.push({
          code: 'missing_source_button',
          severity: 'error',
          elementKind: 'edge',
          elementId: edge.id,
        });
      }
      if (edge.mode !== 'by_button') {
        problems.push({
          code: 'invalid_edge_mode',
          severity: 'error',
          elementKind: 'edge',
          elementId: edge.id,
        });
      }
      break;
    case 'project_action':
      if (facts.projectActionIds && !facts.projectActionIds.has(edge.source.actionId)) {
        problems.push({
          code: 'missing_source_button',
          severity: 'error',
          elementKind: 'edge',
          elementId: edge.id,
        });
      }
      if (edge.mode !== 'by_button') {
        problems.push({
          code: 'invalid_edge_mode',
          severity: 'error',
          elementKind: 'edge',
          elementId: edge.id,
        });
      }
      break;
    case 'folder_action': {
      const area = areaById.get(edge.source.areaId);
      const treeNode = area ? treeById.get(area.treeNodeId) : null;
      if (!area || !treeNode) {
        problems.push({
          code: 'missing_area',
          severity: 'error',
          elementKind: 'edge',
          elementId: edge.id,
        });
      } else if (
        facts.folderActionIdsByKind &&
        !facts.folderActionIdsByKind.get(treeNode.kindId)?.has(edge.source.actionId)
      ) {
        problems.push({
          code: 'missing_source_button',
          severity: 'error',
          elementKind: 'edge',
          elementId: edge.id,
        });
      }
      if (edge.mode !== 'by_button') {
        problems.push({
          code: 'invalid_edge_mode',
          severity: 'error',
          elementKind: 'edge',
          elementId: edge.id,
        });
      }
      break;
    }
    case 'card': {
      const sourceCard = cardById.get(edge.source.cardId);
      if (!sourceCard) {
        problems.push({
          code: 'missing_card',
          severity: 'error',
          elementKind: 'edge',
          elementId: edge.id,
        });
        break;
      }
      const typeFacts = facts.taskTypes.get(sourceCard.typeId);
      const { trigger } = edge.source;
      if (trigger === 'stage_reached' || trigger === 'stage_at_least') {
        if (!edge.source.stageId || (typeFacts && !typeFacts.stageIds.has(edge.source.stageId))) {
          problems.push({
            code: 'missing_source_stage',
            severity: 'error',
            elementKind: 'edge',
            elementId: edge.id,
          });
        }
        if (edge.mode !== 'auto') {
          problems.push({
            code: 'invalid_edge_mode',
            severity: 'error',
            elementKind: 'edge',
            elementId: edge.id,
          });
        }
      } else if (trigger === 'button') {
        if (
          !edge.source.transitionId ||
          (typeFacts && !typeFacts.transitionIds.has(edge.source.transitionId))
        ) {
          problems.push({
            code: 'missing_source_button',
            severity: 'error',
            elementKind: 'edge',
            elementId: edge.id,
          });
        }
        if (edge.mode !== 'by_button') {
          problems.push({
            code: 'invalid_edge_mode',
            severity: 'error',
            elementKind: 'edge',
            elementId: edge.id,
          });
        }
      } else if (trigger === 'action') {
        if (
          !edge.source.actionId ||
          (typeFacts && !typeFacts.actionIds.has(edge.source.actionId))
        ) {
          problems.push({
            code: 'missing_source_button',
            severity: 'error',
            elementKind: 'edge',
            elementId: edge.id,
          });
        }
        if (edge.mode !== 'by_button') {
          problems.push({
            code: 'invalid_edge_mode',
            severity: 'error',
            elementKind: 'edge',
            elementId: edge.id,
          });
        }
      } else if (trigger === 'field_changed') {
        const fk = edge.source.fieldKey;
        if (fk?.startsWith('cf.') && !facts.activeFieldIds.has(fk.slice(3))) {
          problems.push({
            code: 'missing_field',
            severity: 'error',
            elementKind: 'edge',
            elementId: edge.id,
          });
        }
        if (edge.mode !== 'auto') {
          problems.push({
            code: 'invalid_edge_mode',
            severity: 'error',
            elementKind: 'edge',
            elementId: edge.id,
          });
        }
      }
      break;
    }
  }
}
