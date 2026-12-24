import type { ConditionPredicate, FolderIndicatorDef, NodeKind } from '@nodus/contracts';

import {
  collectFormulaRefFieldNumbers,
  collectFormulaRegistryLookupIds,
  collectWhereIndicatorIds,
  isOutsideProjectEditorQuerySubject,
  refFieldIdOfSubject,
} from '../../../core/lists/registry-ast.helper.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';

/** Ссылки показателя `folder_tasks` на типы и стадии задач. */
export interface FolderTaskIndicatorEntry {
  indId: string;
  typeIds: string[];
  stageIds: string[];
}

/** Минимальный набор методов каталога для fail-closed проверки показателей `folder_tasks`. */
export type FolderTaskCatalogPort = Pick<
  ProcessCatalogReader,
  'isTypeVisibleFor' | 'taskVisibilityScope' | 'taskTypeIdsByStageIds'
>;

/**
 * Единая fail-closed проверка доступа пользователя к набору показателей `folder_tasks` (#469).
 * Используется и на чтении (`FolderIndicatorHydratorService.hiddenIndicatorIds`), и на записи
 * (`assertNodeKindRegistriesAllowed`): возвращает id показателей, ссылающихся хотя бы на один
 * закрытый/restricted тип задачи, неизвестную стадию, либо все показатели при недоступном порте.
 */
export async function findForbiddenFolderTaskIndicatorIds(
  entries: readonly FolderTaskIndicatorEntry[],
  catalog: FolderTaskCatalogPort | undefined,
  userId: string,
): Promise<Set<string>> {
  const forbidden = new Set<string>();
  if (entries.length === 0) return forbidden;
  const allTypeIds = new Set<string>();
  const allStageIds = new Set<string>();
  for (const entry of entries) {
    for (const tid of entry.typeIds) allTypeIds.add(tid);
    for (const sid of entry.stageIds) allStageIds.add(sid);
  }
  const stageToTypes = new Map<string, string[]>();
  if (allStageIds.size > 0) {
    if (typeof catalog?.taskTypeIdsByStageIds !== 'function') {
      for (const entry of entries) {
        if (entry.stageIds.length > 0) forbidden.add(entry.indId);
      }
    } else {
      const resolved = await catalog.taskTypeIdsByStageIds([...allStageIds]);
      for (const [sid, tids] of resolved) {
        if (tids.length === 0) continue;
        stageToTypes.set(sid, tids);
        for (const tid of tids) allTypeIds.add(tid);
      }
      for (const entry of entries) {
        if (entry.stageIds.some((sid) => !(stageToTypes.get(sid)?.length ?? 0))) {
          forbidden.add(entry.indId);
        }
      }
    }
  }
  if (allTypeIds.size === 0) return forbidden;
  if (
    typeof catalog?.isTypeVisibleFor !== 'function' ||
    typeof catalog?.taskVisibilityScope !== 'function'
  ) {
    for (const entry of entries) forbidden.add(entry.indId);
    return forbidden;
  }
  const visScope = await catalog.taskVisibilityScope(userId);
  const restrictedSet = new Set(visScope.restrictedTypeIds);
  const visibleType = new Map<string, boolean>();
  await Promise.all(
    [...allTypeIds].map(async (typeId) => {
      const ok = !restrictedSet.has(typeId) && (await catalog.isTypeVisibleFor!(typeId, userId));
      visibleType.set(typeId, ok);
    }),
  );
  for (const entry of entries) {
    const resolvedStageTypes = entry.stageIds.flatMap((sid) => stageToTypes.get(sid) ?? []);
    const typesToCheck = [...entry.typeIds, ...resolvedStageTypes];
    if (typesToCheck.some((tid) => visibleType.get(tid) !== true)) {
      forbidden.add(entry.indId);
    }
  }
  return forbidden;
}

/**
 * Вспомогательные функции проверки прав доступа к показателям и действиям видов папок (#865, #469):
 * маскирование защищённых правил и извлечение ссылок на реестры, шаблоны, показатели и типы задач.
 */

/** Собирает все UUID типов и стадий задач из списка предикатов `type_is` / `type_in` / `stage_is`. */
function collectPredicateTaskRefs(
  predicates: readonly ConditionPredicate[] | undefined,
  typeIds: Set<string>,
  stageIds: Set<string>,
): void {
  if (!predicates) return;
  for (const pred of predicates) {
    if (pred.kind === 'type_is') typeIds.add(pred.typeId);
    else if (pred.kind === 'type_in') {
      for (const typeId of pred.typeIds) typeIds.add(typeId);
    } else if (pred.kind === 'stage_is') {
      stageIds.add(pred.stageId);
    }
  }
}

/**
 * Извлекает все UUID типов и стадий задач, на которые ссылается показатель `folder_tasks`:
 * из `source.typeIds`, предикатов `where` и `aggregate.match` (`ratio`/`all`).
 */
export function collectIndicatorTaskRefs(ind: FolderIndicatorDef): {
  typeIds: string[];
  stageIds: string[];
} {
  if (ind.source.kind !== 'folder_tasks') return { typeIds: [], stageIds: [] };
  const typeIds = new Set<string>(ind.source.typeIds);
  const stageIds = new Set<string>();
  collectPredicateTaskRefs(ind.where, typeIds, stageIds);
  if (ind.kind === 'summary' && 'match' in ind.aggregate) {
    collectPredicateTaskRefs(ind.aggregate.match, typeIds, stageIds);
  }
  return { typeIds: [...typeIds], stageIds: [...stageIds] };
}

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

/** Извлекает из действия папки ссылки на реестры, шаблоны задач, показатели `ind.*`, `ref_field` и запросы вне проекта. */
export function extractActionRegistryRefs(action: NonNullable<NodeKind['actions']>[number]) {
  const registryIds = new Set<string>();
  const templateIds = new Set<string>();
  const indicatorIds = new Set<string>();
  const refFieldIds = new Set<string>();
  const refFieldNumbers = new Set<number>();
  let hasOutsideProjectEditorQuery = false;
  const inspectSubject = (subject: unknown, where: unknown, isQuery: boolean): void => {
    collectWhereIndicatorIds(where, indicatorIds);
    if (isQuery && isOutsideProjectEditorQuerySubject(subject)) {
      hasOutsideProjectEditorQuery = true;
    }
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
    if (cond.kind === 'records') inspectSubject(cond.query.subject, cond.query.where, true);
  }
  for (const val of action.rules.validators ?? []) {
    if (val.kind === 'records') inspectSubject(val.query.subject, val.query.where, true);
  }
  for (const step of action.rules.steps ?? []) {
    if (step.kind === 'add_registry_row') registryIds.add(step.registryId);
    if (step.kind === 'create_tasks' && step.templateId) templateIds.add(step.templateId);
    if ('target' in step && step.target) {
      inspectSubject(step.target.subject, step.target.where, false);
    }
    if ('condition' in step && step.condition && step.condition.kind === 'records') {
      inspectSubject(step.condition.query.subject, step.condition.query.where, true);
    }
  }
  collectFormulaRegistryLookupIds(action, registryIds);
  collectFormulaRefFieldNumbers(action, refFieldNumbers);
  return {
    registryIds,
    templateIds,
    indicatorIds,
    refFieldIds,
    refFieldNumbers,
    hasOutsideProjectEditorQuery,
  };
}
