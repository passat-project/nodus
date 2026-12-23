import {
  customFieldIdOfKey,
  type WorkflowCondition,
  type WorkflowProblem,
  type WorkflowStep,
  type WorkflowValidator,
} from '@nodus/contracts';

import {
  collectFormulaRefFieldNumbers,
  collectFormulaRegistryLookupIds,
  collectWhereIndicatorIds,
  isOutsideProjectEditorQuerySubject,
  refFieldIdOfSubject,
  stepsMutateOutsideProjectScope,
} from '../../../../core/lists/registry-ast.helper.js';

/** Ссылка мутирующего шага маршрута на реестр. */
export interface RegistryStepRef {
  kind: 'add_registry_row' | 'update_registry_row' | 'delete_registry_row';
  registryId: string;
  owner: Pick<WorkflowProblem, 'transitionId' | 'actionId' | 'ruleId'>;
}

/** Ссылка `records`-выборки маршрута на реестр. */
export interface RegistryViewRef {
  registryId: string;
  owner: Pick<WorkflowProblem, 'transitionId' | 'actionId' | 'ruleId'>;
}

/** Собирает все ссылки на реестры, `ref_field`, показатели `ind.*`, ВПР и кросс-записные операции. */
export function collectWorkflowRegistryRefs(source: {
  transitions: readonly {
    id: string;
    rules: {
      conditions?: readonly WorkflowCondition[];
      validators?: readonly WorkflowValidator[];
      steps?: readonly WorkflowStep[];
    };
  }[];
  actions?: readonly {
    id: string;
    rules: {
      conditions?: readonly WorkflowCondition[];
      validators?: readonly WorkflowValidator[];
      steps?: readonly WorkflowStep[];
    };
  }[];
  rules?: readonly {
    id: string;
    ownerId?: string | null;
    event: { kind: string; registryId?: string };
    conditions?: readonly WorkflowCondition[];
    steps?: readonly WorkflowStep[];
  }[];
  creation?: unknown;
}): {
  stepRefs: RegistryStepRef[];
  ruleRefs: { registryId: string; ruleId: string }[];
  ruleOwnerIds: (string | null)[];
  viewRefs: RegistryViewRef[];
  refFieldIds: Set<string>;
  refFieldNumbers: Set<number>;
  indicatorIds: Set<string>;
  formulaRegistryIds: Set<string>;
  templateIds: Set<string>;
  hasOutsideProjectMutation: boolean;
  hasOutsideProjectQuery: boolean;
} {
  const stepRefs: RegistryStepRef[] = [];
  const ruleRefs: { registryId: string; ruleId: string }[] = [];
  const ruleOwnerIds: (string | null)[] = [];
  const viewRefs: RegistryViewRef[] = [];
  const refFieldIds = new Set<string>();
  const refFieldNumbers = new Set<number>();
  const indicatorIds = new Set<string>();
  const formulaRegistryIds = new Set<string>();
  const templateIds = new Set<string>();
  let hasOutsideProjectMutation = false;
  let hasOutsideProjectQuery = false;

  const inspectSubject = (
    subject: unknown,
    where: unknown,
    owner: RegistryStepRef['owner'],
    isQuery = false,
  ): void => {
    collectWhereIndicatorIds(where, indicatorIds);
    const refFid = refFieldIdOfSubject(subject);
    if (refFid) refFieldIds.add(refFid);
    if (isQuery && isOutsideProjectEditorQuerySubject(subject)) {
      hasOutsideProjectQuery = true;
    }
    if (
      subject &&
      typeof subject === 'object' &&
      (subject as { kind?: unknown }).kind === 'registry_rows' &&
      typeof (subject as { registryId?: unknown }).registryId === 'string'
    ) {
      viewRefs.push({ registryId: (subject as { registryId: string }).registryId, owner });
    }
  };

  const collectQueries = (
    items: readonly (WorkflowCondition | WorkflowValidator)[] | undefined,
    owner: RegistryStepRef['owner'],
  ): void => {
    for (const item of items ?? []) {
      if (item.kind === 'records') {
        inspectSubject(item.query.subject, item.query.where, owner, true);
      }
    }
  };

  const collectSteps = (
    steps: readonly WorkflowStep[] | undefined,
    owner: RegistryStepRef['owner'],
  ): void => {
    if (stepsMutateOutsideProjectScope(steps)) hasOutsideProjectMutation = true;
    for (const step of steps ?? []) {
      if ('condition' in step && step.condition) {
        collectQueries([step.condition as WorkflowCondition], owner);
      }
      if ('target' in step && step.target) {
        inspectSubject(step.target.subject, step.target.where, owner);
      }
      if (step.kind === 'for_each') collectSteps(step.steps, owner);
      else if (step.kind === 'create_tasks' && step.templateId) templateIds.add(step.templateId);
      else if (
        step.kind === 'add_registry_row' ||
        step.kind === 'update_registry_row' ||
        step.kind === 'delete_registry_row'
      ) {
        stepRefs.push({ kind: step.kind, registryId: step.registryId, owner });
        // Проверяем целевые реестры колонок `registry_row` в `step.writes` и `step.refField`,
        // а также показатели папок в фильтрах `step.where`.
        if ('writes' in step && Array.isArray(step.writes)) {
          for (const write of step.writes) {
            const fieldId = customFieldIdOfKey(write.field);
            if (fieldId) refFieldIds.add(fieldId);
          }
        }
        if ('refField' in step && typeof step.refField === 'string') {
          const refFieldId = customFieldIdOfKey(step.refField);
          if (refFieldId) refFieldIds.add(refFieldId);
        }
        if ('where' in step && Array.isArray(step.where)) {
          collectWhereIndicatorIds(step.where, indicatorIds);
        }
      }
    }
  };

  for (const t of source.transitions) {
    const owner = { transitionId: t.id };
    collectQueries(t.rules.conditions, owner);
    collectQueries(t.rules.validators, owner);
    collectSteps(t.rules.steps, owner);
  }
  for (const a of source.actions ?? []) {
    const owner = { actionId: a.id };
    collectQueries(a.rules.conditions, owner);
    collectQueries(a.rules.validators, owner);
    collectSteps(a.rules.steps, owner);
  }
  for (const r of source.rules ?? []) {
    const owner = { ruleId: r.id };
    ruleOwnerIds.push(r.ownerId ?? null);
    collectQueries(r.conditions, owner);
    collectSteps(r.steps, owner);
    if (
      (r.event.kind === 'registry_row_created' ||
        r.event.kind === 'registry_row_updated' ||
        r.event.kind === 'registry_row_deleted') &&
      r.event.registryId
    ) {
      ruleRefs.push({ registryId: r.event.registryId, ruleId: r.id });
    }
  }
  // Собираем все `registry_lookup` (ВПР) и числовые `ref_field` во всех формулах документа.
  collectFormulaRegistryLookupIds(source, formulaRegistryIds);
  collectFormulaRefFieldNumbers(source, refFieldNumbers);

  return {
    stepRefs,
    ruleRefs,
    ruleOwnerIds,
    viewRefs,
    refFieldIds,
    refFieldNumbers,
    indicatorIds,
    formulaRegistryIds,
    templateIds,
    hasOutsideProjectMutation,
    hasOutsideProjectQuery,
  };
}
