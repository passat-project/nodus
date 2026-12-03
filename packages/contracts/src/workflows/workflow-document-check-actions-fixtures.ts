import type {
  WorkflowDraftAction,
  WorkflowDraftDocument,
  WorkflowDraftStage,
  WorkflowDraftTransition,
} from './workflow-document.schemas.js';
import { checkWorkflowDocument } from './workflow-document-check.js';
import type { WorkflowActorRole, WorkflowTransitionRules } from './workflow.schemas.js';

/** Фабрика тестовой стадии черновика маршрута. */
export const mkStage = (
  id: string,
  name: string,
  systemState: WorkflowDraftStage['systemState'],
  extra: Partial<WorkflowDraftStage> = {},
): WorkflowDraftStage => ({
  id,
  code: null,
  name,
  color: 'neutral',
  systemState,
  outcome: systemState === 'closed' ? 'success' : null,
  resultIssued: false,
  isInitial: false,
  sortOrder: 0,
  ...extra,
});

/** Фабрика правил перехода/действия с ограничением по ролям. */
export const roles = (...list: WorkflowActorRole[]): WorkflowTransitionRules => ({
  conditions: [{ kind: 'role_in', roles: [...list] }],
  validators: [],
  steps: [],
});

/** Фабрика тестового перехода черновика маршрута. */
export const mkTransition = (
  id: string,
  name: string,
  from: string | null,
  to: string,
  extra: Partial<WorkflowDraftTransition> = {},
): WorkflowDraftTransition => ({
  id,
  code: null,
  name,
  fromStageId: from,
  toStageId: to,
  display: 'button',
  intent: 'action',
  sortOrder: 0,
  rules: roles('assignee'),
  form: { enabled: false, sections: [] },
  ...extra,
});

/** Фабрика тестового действия черновика маршрута. */
export const mkAction = (id: string, name: string, extra: Partial<WorkflowDraftAction> = {}) => ({
  id,
  code: null,
  name,
  stageId: 's2',
  display: 'button' as const,
  sortOrder: 0,
  rules: roles('assignee'),
  form: {
    enabled: true,
    sections: [{ kind: 'comment' as const, label: 'Что уточнить', required: false }],
  },
  ...extra,
});

/** Базовый валидный документ маршрута с настраиваемым списком действий. */
export function baseDocument(
  actions: WorkflowDraftDocument['actions'] = [],
): WorkflowDraftDocument {
  return {
    stages: [
      mkStage('s1', 'Ожидает', 'backlog', { isInitial: true }),
      mkStage('s2', 'В работе', 'active'),
      mkStage('s5', 'Завершена', 'closed', { outcome: 'success' }),
    ],
    transitions: [
      mkTransition('t-start', 'Взять в работу', 's1', 's2', { display: 'primary' }),
      mkTransition('t-complete', 'Завершить', 's2', 's5', { display: 'primary' }),
    ],
    actions,
  };
}

/** Список кодов проблем, возвращаемых проверкой документа маршрута. */
export const codes = (doc: WorkflowDraftDocument) => checkWorkflowDocument(doc).map((p) => p.code);
