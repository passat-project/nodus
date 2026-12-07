import {
  Permission,
  ui,
  type ProcessCategory,
  type WorkflowCondition,
  type WorkflowDocument,
  type WorkflowProblem,
  type WorkflowStep,
  type WorkflowValidator,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import type { CustomFieldRegistry } from '../../../custom-fields/ports/custom-field-registry.port.js';
import type { FieldBindingTargetReader } from '../../../projects/ports/field-binding-targets.port.js';
import type { ProjectActor } from '../../../projects/ports/project-reader.port.js';
import type { RegistryReader } from '../../../registries/ports/registry-reader.port.js';
import type { ProcessCatalogReader } from '../../ports/process-catalog-reader.port.js';
import {
  collectFormulaRefFieldNumbers,
  collectFormulaRegistryLookupIds,
  collectWhereIndicatorIds,
  refFieldIdOfSubject,
  stepsMutateExternalRefField,
} from '../../../../core/lists/registry-ast.helper.js';

interface RegistryStepRef {
  kind: 'add_registry_row' | 'update_registry_row' | 'delete_registry_row';
  registryId: string;
  owner: Pick<WorkflowProblem, 'transitionId' | 'actionId' | 'ruleId'>;
}

interface RegistryViewRef {
  registryId: string;
  owner: Pick<WorkflowProblem, 'transitionId' | 'actionId' | 'ruleId'>;
}

/** Операция реестра, требуемая шагом процесса для проверки прав публикатора. */
const STEP_REGISTRY_ACTION: Record<RegistryStepRef['kind'], 'create' | 'edit' | 'delete'> = {
  add_registry_row: 'create',
  update_registry_row: 'edit',
  delete_registry_row: 'delete',
};

/** Собирает все ссылки на реестры, `ref_field`, показатели `ind.*`, ВПР и кросс-записные мутации. */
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
    event: { kind: string; registryId?: string };
    conditions?: readonly WorkflowCondition[];
    steps?: readonly WorkflowStep[];
  }[];
  creation?: unknown;
}): {
  stepRefs: RegistryStepRef[];
  ruleRefs: { registryId: string; ruleId: string }[];
  viewRefs: RegistryViewRef[];
  refFieldIds: Set<string>;
  refFieldNumbers: Set<number>;
  indicatorIds: Set<string>;
  formulaRegistryIds: Set<string>;
  templateIds: Set<string>;
  hasExternalRefMutation: boolean;
} {
  const stepRefs: RegistryStepRef[] = [];
  const ruleRefs: { registryId: string; ruleId: string }[] = [];
  const viewRefs: RegistryViewRef[] = [];
  const refFieldIds = new Set<string>();
  const refFieldNumbers = new Set<number>();
  const indicatorIds = new Set<string>();
  const formulaRegistryIds = new Set<string>();
  const templateIds = new Set<string>();
  let hasExternalRefMutation = false;

  const inspectSubject = (
    subject: unknown,
    where: unknown,
    owner: RegistryStepRef['owner'],
  ): void => {
    collectWhereIndicatorIds(where, indicatorIds);
    const refFid = refFieldIdOfSubject(subject);
    if (refFid) refFieldIds.add(refFid);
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
      if (item.kind === 'records') inspectSubject(item.query.subject, item.query.where, owner);
    }
  };

  const collectSteps = (
    steps: readonly WorkflowStep[] | undefined,
    owner: RegistryStepRef['owner'],
  ): void => {
    if (stepsMutateExternalRefField(steps)) hasExternalRefMutation = true;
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
    viewRefs,
    refFieldIds,
    refFieldNumbers,
    indicatorIds,
    formulaRegistryIds,
    templateIds,
    hasExternalRefMutation,
  };
}

/**
 * Проверяет права редактора маршрута проекта без `workflow.manage`:
 * - запрет триггеров `registry_row_*` и кросс-записных мутирующих шагов по `ref_field`;
 * - контроль прав на реестры в шагах, `records`-выборках, `ref_field` (`registry_row`),
 *   показателях `ind.<id>` и формулах `registry_lookup` (ВПР).
 */
export async function assertProjectEditorRegistryAccess(
  registries: RegistryReader | undefined,
  refs: ReturnType<typeof collectWorkflowRegistryRefs>,
  actor: ProjectActor,
  tx: TransactionClient,
  deps?: {
    customFields?: CustomFieldRegistry;
    nodeKinds?: FieldBindingTargetReader;
    catalog?: Pick<ProcessCatalogReader, 'canUseTaskTemplate'>;
  },
): Promise<void> {
  if (actor.permissions.includes(Permission.WORKFLOW_MANAGE)) return;
  if (refs.ruleRefs.length > 0) {
    throw DomainException.forbidden(
      'Registry triggers in project workflows require workflow.manage permission',
    );
  }
  if (refs.hasExternalRefMutation) {
    throw DomainException.forbidden(
      'Cross-record ref_field mutations in project workflows require workflow.manage permission',
    );
  }
  if (refs.templateIds.size > 0 && deps?.catalog?.canUseTaskTemplate) {
    for (const templateId of refs.templateIds) {
      if (!(await deps.catalog.canUseTaskTemplate(templateId, actor, tx))) {
        throw DomainException.forbidden('Missing access to target task template');
      }
    }
  }
  if (!registries) return;

  const extraViewIds = new Set<string>(refs.formulaRegistryIds);
  if ((refs.refFieldIds.size > 0 || refs.refFieldNumbers.size > 0) && deps?.customFields) {
    const defs = await deps.customFields.definitions({}, tx);
    for (const def of defs) {
      const matched = refs.refFieldIds.has(def.id) || refs.refFieldNumbers.has(def.number);
      if (!matched || def.type !== 'registry_row') continue;
      const regId = (def.settings as { registryId?: unknown } | null)?.registryId;
      if (typeof regId === 'string') extraViewIds.add(regId);
    }
  }
  if (refs.indicatorIds.size > 0 && deps?.nodeKinds) {
    const kinds = await deps.nodeKinds.nodeKinds();
    for (const kind of kinds) {
      for (const indId of refs.indicatorIds) {
        const regId = kind.indicatorRegistryIds?.[indId];
        if (regId) extraViewIds.add(regId);
      }
    }
  }

  const checked = new Set<string>();
  const requireAction = async (
    registryId: string,
    action: 'view' | 'create' | 'edit' | 'delete',
  ): Promise<void> => {
    const key = `${registryId}:${action}`;
    if (checked.has(key)) return;
    checked.add(key);
    const allowed =
      typeof registries.canAccessRegistryAction === 'function'
        ? await registries.canAccessRegistryAction(registryId, action, actor, tx)
        : await registries.canViewRegistry(registryId, actor);
    if (!allowed) {
      throw DomainException.forbidden('Missing access to target registry');
    }
  };
  for (const ref of refs.stepRefs) {
    await requireAction(ref.registryId, STEP_REGISTRY_ACTION[ref.kind]);
  }
  for (const ref of refs.viewRefs) {
    await requireAction(ref.registryId, 'view');
  }
  for (const regId of extraViewIds) {
    await requireAction(regId, 'view');
  }
}

/**
 * Серверная проверка ссылок на реестры при публикации маршрута (#636, #856).
 */
export async function checkWorkflowRegistries(
  registries: RegistryReader | undefined,
  document: WorkflowDocument,
  tx: TransactionClient,
  opts?: {
    category?: ProcessCategory;
    actor?: ProjectActor;
    customFields?: CustomFieldRegistry;
    nodeKinds?: FieldBindingTargetReader;
    catalog?: Pick<ProcessCatalogReader, 'canUseTaskTemplate'>;
  },
): Promise<WorkflowProblem[]> {
  if (!registries) return [];

  const refs = collectWorkflowRegistryRefs(document);
  if (opts?.category === 'project' && opts.actor !== undefined) {
    await assertProjectEditorRegistryAccess(registries, refs, opts.actor, tx, {
      customFields: opts.customFields,
      nodeKinds: opts.nodeKinds,
      catalog: opts.catalog,
    });
  }

  const allIds = [
    ...new Set([
      ...refs.stepRefs.map((s) => s.registryId),
      ...refs.ruleRefs.map((r) => r.registryId),
      ...refs.viewRefs.map((v) => v.registryId),
    ]),
  ];
  if (allIds.length === 0) return [];

  const loaded = await registries.listRefs(allIds, tx);
  const byId = new Map(loaded.map((ref) => [ref.id, ref]));
  const problems: WorkflowProblem[] = [];

  for (const ref of [...refs.stepRefs, ...refs.viewRefs]) {
    const found = byId.get(ref.registryId);
    if (!found || found.archivedAt !== null) {
      problems.push({
        code: 'step_target_unsupported',
        severity: 'error',
        ...ref.owner,
        detail: ui.registries.publish.registryMissing,
      });
    }
  }

  for (const ref of refs.ruleRefs) {
    const found = byId.get(ref.registryId);
    if (!found || found.archivedAt !== null) {
      problems.push({
        code: 'step_target_unsupported',
        severity: 'error',
        ruleId: ref.ruleId,
        detail: ui.registries.publish.ruleRegistryMissing,
      });
    }
  }

  return problems;
}
