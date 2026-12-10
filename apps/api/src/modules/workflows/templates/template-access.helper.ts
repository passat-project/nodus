import {
  hasUnrestrictedTaskTypeAccess,
  normalizeTypeConfig,
  Permission,
  taskVisibilityOf,
  typeAccessFor,
  type TaskTemplate,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  collectFormulaRefFieldNumbers,
  collectFormulaRegistryLookupIds,
} from '../../../core/lists/registry-ast.helper.js';
import type { RoleMembershipReader } from '../../../core/ports/role-membership.port.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { RegistryReader } from '../../registries/ports/registry-reader.port.js';
import type { ProcessTypesRepository } from '../types/process-types.repository.js';
import { typeSubjectOf } from '../types/type-subject.js';

export interface TemplateAccessDeps {
  types: ProcessTypesRepository;
  membership: RoleMembershipReader;
  registries?: RegistryReader;
  customFields?: CustomFieldRegistry;
}

/**
 * Проверяет доступ редактора (без `workflow.manage`, например `project.setup.manage`)
 * к шаблону задачи:
 * 1. Тип задачи жив, видим (`canView`) и доступен для создания (`canCreate`).
 * 2. Для `taskVisibility: 'restricted'` редактор имеет доступ к задачам этого типа.
 * 3. Все формулы внутри шаблона (`registry_lookup`, Formula AST `ref_field` на `registry_row`)
 *    ссылаются только на реестры, доступные редактору на просмотр (fail-closed без `registries`).
 */
export async function filterAllowedTaskTemplatesForEditor(
  deps: TemplateAccessDeps,
  templates: readonly TaskTemplate[],
  actor: ProjectActor,
  tx?: TransactionClient,
): Promise<TaskTemplate[]> {
  if (actor.permissions.includes(Permission.WORKFLOW_MANAGE) || templates.length === 0) {
    return [...templates];
  }
  const typeIds = [...new Set(templates.map((t) => t.typeId))];
  const [subject, typeRows] = await Promise.all([
    typeSubjectOf(deps.membership, actor.id),
    deps.types.findByIds(typeIds),
  ]);
  const typeById = new Map(typeRows.map((row) => [row.id, row]));

  const eligible: TaskTemplate[] = [];
  const allRefNumbers = new Set<number>();
  const regIdsByTemplate = new Map<string, Set<string>>();
  const refNumsByTemplate = new Map<string, Set<number>>();

  for (const tpl of templates) {
    const type = typeById.get(tpl.typeId);
    if (!type || type.archivedAt || type.category !== 'task') continue;
    const config = normalizeTypeConfig(type.config);
    const viewer = typeAccessFor({ config, creatable: type.creatable }, subject);
    if (!viewer.canView || !viewer.canCreate) continue;
    if (
      taskVisibilityOf(config.access).mode === 'restricted' &&
      !hasUnrestrictedTaskTypeAccess({ config }, subject)
    ) {
      continue;
    }
    const regIds = new Set<string>();
    const refNums = new Set<number>();
    collectFormulaRegistryLookupIds(tpl, regIds);
    collectFormulaRefFieldNumbers(tpl, refNums);
    regIdsByTemplate.set(tpl.id, regIds);
    refNumsByTemplate.set(tpl.id, refNums);
    for (const num of refNums) allRefNumbers.add(num);
    eligible.push(tpl);
  }
  if (eligible.length === 0) return [];

  const refNumToReg = new Map<number, string>();
  if (allRefNumbers.size > 0) {
    if (!deps.customFields) return [];
    const defs = await deps.customFields.definitions({}, tx);
    for (const def of defs) {
      if (!allRefNumbers.has(def.number) || def.type !== 'registry_row') continue;
      const regId = (def.settings as { registryId?: unknown } | null)?.registryId;
      if (typeof regId === 'string') refNumToReg.set(def.number, regId);
    }
  }

  const allRegIds = new Set<string>();
  for (const tpl of eligible) {
    const regIds = regIdsByTemplate.get(tpl.id)!;
    for (const num of refNumsByTemplate.get(tpl.id)!) {
      const regId = refNumToReg.get(num);
      if (regId) regIds.add(regId);
    }
    for (const regId of regIds) allRegIds.add(regId);
  }
  if (allRegIds.size === 0) return eligible;
  if (!deps.registries) return [];

  const allowedRegs = new Set<string>();
  await Promise.all(
    [...allRegIds].map(async (regId) => {
      const ok =
        typeof deps.registries!.canAccessRegistryAction === 'function'
          ? await deps.registries!.canAccessRegistryAction(regId, 'view', actor, tx)
          : await deps.registries!.canViewRegistry(regId, actor);
      if (ok) allowedRegs.add(regId);
    }),
  );

  return eligible.filter((tpl) => {
    for (const regId of regIdsByTemplate.get(tpl.id)!) {
      if (!allowedRegs.has(regId)) return false;
    }
    return true;
  });
}

/**
 * Проверяет право редактора без `workflow.manage` добавить/изменить карточку типа задачи
 * в схеме проекта (#38 security): тип жив, `category === 'task'`, видим (`canView`),
 * при `requireCreate` доступен на создание (`canCreate`), и не закрыт по `taskVisibility: 'restricted'`.
 */
export async function canUseTaskTypeForSchemeEditor(
  deps: Pick<TemplateAccessDeps, 'types' | 'membership'>,
  typeId: string,
  actor: ProjectActor,
  requireCreate: boolean,
): Promise<boolean> {
  if (actor.permissions.includes(Permission.WORKFLOW_MANAGE)) return true;
  const [subject, type] = await Promise.all([
    typeSubjectOf(deps.membership, actor.id),
    deps.types.findById(typeId),
  ]);
  if (!type || type.archivedAt || type.category !== 'task') return false;
  const config = normalizeTypeConfig(type.config);
  const viewer = typeAccessFor({ config, creatable: type.creatable }, subject);
  if (!viewer.canView) return false;
  if (requireCreate && !viewer.canCreate) return false;
  if (
    taskVisibilityOf(config.access).mode === 'restricted' &&
    !hasUnrestrictedTaskTypeAccess({ config }, subject)
  ) {
    return false;
  }
  return true;
}
