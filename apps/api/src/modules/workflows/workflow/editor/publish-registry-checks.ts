import {
  Permission,
  ui,
  type ProcessCategory,
  type WorkflowDocument,
  type WorkflowProblem,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import type { CustomFieldRegistry } from '../../../custom-fields/ports/custom-field-registry.port.js';
import type { FieldBindingTargetReader } from '../../../projects/ports/field-binding-targets.port.js';
import type { ProjectActor } from '../../../projects/ports/project-reader.port.js';
import type { RegistryReader } from '../../../registries/ports/registry-reader.port.js';
import type { ProcessCatalogReader } from '../../ports/process-catalog-reader.port.js';
import { collectWorkflowRegistryRefs, type RegistryStepRef } from './workflow-registry-refs.js';

export { collectWorkflowRegistryRefs } from './workflow-registry-refs.js';

/** Операция реестра, требуемая шагом процесса для проверки прав публикатора. */
const STEP_REGISTRY_ACTION: Record<RegistryStepRef['kind'], 'create' | 'edit' | 'delete'> = {
  add_registry_row: 'create',
  update_registry_row: 'edit',
  delete_registry_row: 'delete',
};

/**
 * Проверяет права редактора маршрута проекта без `workflow.manage` (fail-closed):
 * - запрет триггеров `registry_row_*`, мутаций и `records`-оракулов вне периметра проекта/папок/реестров;
 * - контроль прав на шаблоны задач (`create_tasks`), реестры в шагах, `records`-выборках,
 *   `ref_field` (`registry_row`), показателях `ind.<id>` и формулах `registry_lookup` (ВПР).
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
  // Запрет имперсонации через чужой `rule.ownerId` или `ownerId: null` (`SYSTEM_ACTOR`) без `workflow.manage` (#856).
  if (refs.ruleOwnerIds.some((ownerId) => ownerId !== actor.id)) {
    throw DomainException.forbidden(
      'Project workflow rules without workflow.manage must have ownerId equal to current user',
    );
  }
  if (refs.hasOutsideProjectMutation) {
    throw DomainException.forbidden(
      'Cross-record mutations outside project scope require workflow.manage permission',
    );
  }
  if (refs.hasOutsideProjectQuery) {
    throw DomainException.forbidden(
      'Record queries outside project/registry scope require workflow.manage permission',
    );
  }
  if (refs.templateIds.size > 0) {
    if (!deps?.catalog?.canUseTaskTemplate) {
      throw DomainException.forbidden('Task template access checker unavailable');
    }
    for (const templateId of refs.templateIds) {
      if (!(await deps.catalog.canUseTaskTemplate(templateId, actor, tx))) {
        throw DomainException.forbidden('Missing access to target task template');
      }
    }
  }

  const extraViewIds = new Set<string>(refs.formulaRegistryIds);
  if (refs.refFieldIds.size > 0 || refs.refFieldNumbers.size > 0) {
    if (!deps?.customFields) {
      throw DomainException.forbidden('Custom field registry unavailable');
    }
    const defs = await deps.customFields.definitions({}, tx);
    for (const def of defs) {
      const matched = refs.refFieldIds.has(def.id) || refs.refFieldNumbers.has(def.number);
      if (!matched || def.type !== 'registry_row') continue;
      const regId = (def.settings as { registryId?: unknown } | null)?.registryId;
      if (typeof regId === 'string') extraViewIds.add(regId);
    }
  }
  if (refs.indicatorIds.size > 0) {
    if (!deps?.nodeKinds) {
      throw DomainException.forbidden('Node kind registry unavailable');
    }
    const kinds = await deps.nodeKinds.nodeKinds();
    for (const kind of kinds) {
      for (const indId of refs.indicatorIds) {
        const regId = kind.indicatorRegistryIds?.[indId];
        if (regId) extraViewIds.add(regId);
      }
    }
  }

  if (refs.stepRefs.length === 0 && refs.viewRefs.length === 0 && extraViewIds.size === 0) return;
  if (!registries) {
    throw DomainException.forbidden('Registry reader unavailable');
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
        : action === 'view'
          ? await registries.canViewRegistry(registryId, actor)
          : false;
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
  const refs = collectWorkflowRegistryRefs(document);
  if (opts?.category === 'project' && opts.actor !== undefined) {
    await assertProjectEditorRegistryAccess(registries, refs, opts.actor, tx, {
      customFields: opts.customFields,
      nodeKinds: opts.nodeKinds,
      catalog: opts.catalog,
    });
  }
  if (!registries) return [];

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
        code: 'rule_registry_missing',
        severity: 'error',
        ruleId: ref.ruleId,
        detail: ui.registries.publish.registryMissing,
      });
    }
  }

  return problems;
}
