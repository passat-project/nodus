import type { NodeKind } from '@nodus/contracts';

import {
  collectFormulaRefFieldNumbers,
  collectFormulaRegistryLookupIds,
  collectWhereIndicatorIds,
  refFieldIdOfSubject,
} from '../../../core/lists/registry-ast.helper.js';

/**
 * Вспомогательные функции проверки прав доступа к действиям видов папок (#865, #469):
 * маскирование защищённых правил и извлечение ссылок на реестры, шаблоны и показатели.
 */

/** Возвращает безопасную проекцию действия вида папки без чувствительных правил и формы. */
export function maskFolderAction(
  action: NonNullable<NodeKind['actions']>[number],
): NonNullable<NodeKind['actions']>[number] {
  return {
    id: action.id,
    name: action.name,
    display: action.display,
    sortOrder: action.sortOrder,
    rules: { deciders: [], conditions: [], validators: [], steps: [] },
    form: { enabled: false, fields: [], comment: 'hidden' as const },
  };
}

/** Извлекает из действия папки ссылки на реестры, шаблоны задач, показатели `ind.*` и `ref_field`. */
export function extractActionRegistryRefs(action: NonNullable<NodeKind['actions']>[number]) {
  const registryIds = new Set<string>();
  const templateIds = new Set<string>();
  const indicatorIds = new Set<string>();
  const refFieldIds = new Set<string>();
  const refFieldNumbers = new Set<number>();
  const inspectSubject = (subject: unknown, where: unknown): void => {
    collectWhereIndicatorIds(where, indicatorIds);
    const refFid = refFieldIdOfSubject(subject);
    if (refFid) refFieldIds.add(refFid);
    if (
      subject &&
      typeof subject === 'object' &&
      (subject as { kind?: unknown }).kind === 'registry_rows' &&
      typeof (subject as { registryId?: unknown }).registryId === 'string'
    ) {
      registryIds.add((subject as { registryId: string }).registryId);
    }
  };
  for (const cond of action.rules.conditions ?? []) {
    if (cond.kind === 'records') inspectSubject(cond.query.subject, cond.query.where);
  }
  for (const val of action.rules.validators ?? []) {
    if (val.kind === 'records') inspectSubject(val.query.subject, val.query.where);
  }
  for (const step of action.rules.steps ?? []) {
    if (step.kind === 'add_registry_row') registryIds.add(step.registryId);
    if (step.kind === 'create_tasks' && step.templateId) templateIds.add(step.templateId);
    if ('target' in step && step.target) inspectSubject(step.target.subject, step.target.where);
    if ('condition' in step && step.condition && step.condition.kind === 'records') {
      inspectSubject(step.condition.query.subject, step.condition.query.where);
    }
  }
  collectFormulaRegistryLookupIds(action, registryIds);
  collectFormulaRefFieldNumbers(action, refFieldNumbers);
  return { registryIds, templateIds, indicatorIds, refFieldIds, refFieldNumbers };
}
