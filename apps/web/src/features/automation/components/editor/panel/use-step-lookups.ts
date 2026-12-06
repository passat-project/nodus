import { useQueries } from '@tanstack/react-query';
import type { ProcessType, WorkflowDraftDocument, WorkflowStep } from '@nodus/contracts';
import { customFieldIdOfKey } from '@nodus/contracts';

import { useActiveUsersList } from '../../../../../shared/api/users-list.js';
import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import { workflowDetailOptions } from '../../../../../shared/workflow/workflow-api.js';
import { useProcessTypes } from '../../../api/automation-api.js';
import type { StepPhraseLookups } from '../../../model/step-phrases.js';
import { useAllTaskTemplates } from './use-all-task-templates.js';

/** Типы, кнопки которых нажимают шаги (вложенные — тоже). */
function buttonTypeIds(steps: readonly WorkflowStep[]): string[] {
  const ids = new Set<string>();
  const visit = (list: readonly WorkflowStep[]) => {
    for (const step of list) {
      if (step.kind === 'transition' && step.to.kind === 'button') ids.add(step.to.typeId);
      if (step.kind === 'for_each') visit(step.steps);
    }
  };
  visit(steps);
  return [...ids];
}

/**
 * Справочники фраз шагов (#634): имена атрибутов, типов, кнопок других
 * маршрутов, статусов этого документа и сотрудников — одним хуком для
 * раздела «Шаги» и сводки правой панели.
 */
export function useStepLookups(
  document: WorkflowDraftDocument,
  steps: readonly WorkflowStep[],
): StepPhraseLookups & { types: readonly ProcessType[] } {
  const types = useProcessTypes().data ?? [];
  const definitions = useCustomFieldDefinitions().data ?? [];
  const users = useActiveUsersList().data?.items ?? [];
  const templates = useAllTaskTemplates(types);
  const typeIds = buttonTypeIds(steps);
  const workflowIds = typeIds
    .map((id) => types.find((type) => type.id === id)?.workflowId)
    .filter((id): id is string => typeof id === 'string');
  const details = useQueries({
    queries: workflowIds.map((id) => workflowDetailOptions(id)),
  });
  const buttons = new Map<string, string>();
  for (const detail of details) {
    for (const t of detail.data?.document.transitions ?? []) buttons.set(t.id, t.name);
  }
  return {
    types,
    fieldName: (key) => {
      const id = customFieldIdOfKey(key);
      return definitions.find((definition) => definition.id === id)?.name ?? null;
    },
    typeName: (id) => types.find((type) => type.id === id)?.name ?? null,
    buttonName: (_typeId, transitionId) => buttons.get(transitionId) ?? null,
    stageName: (id) => document.stages.find((stage) => stage.id === id)?.name ?? null,
    userName: (id) => users.find((user) => user.id === id)?.displayName ?? null,
    templateName: (id) => templates.find((template) => template.id === id)?.name ?? null,
  };
}
