import {
  ErrorCode,
  Permission,
  customFieldIdOfKey,
  type FolderActionDef,
  type FolderIndicatorDef,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { RegistryReader } from '../registries/ports/registry-reader.port.js';
import type { ProcessCatalogReader } from '../workflows/ports/process-catalog-reader.port.js';
import {
  collectFormulaRefFieldNumbers,
  collectFormulaRegistryLookupIds,
  collectWhereIndicatorIds,
  isOutsideProjectEditorQuerySubject,
  refFieldIdOfSubject,
} from '../../core/lists/registry-ast.helper.js';
import { collectIndicatorTaskTypeIds } from './indicators/folder-indicator-access.helper.js';
import type { ProjectActor } from './ports/project-reader.port.js';

/**
 * Строгая allowlist-проверка конфигурации действий типа папки (#865, ADR-0042):
 * на папке разрешены только:
 * - `create_tasks` с `place.kind === 'same_folder'` (новые задачи в этой папке);
 * - `set_fields` только для самой папки (`target.subject.kind === 'self'`) и
 *   только для пользовательских атрибутов (`cf.*`);
 * - `add_registry_row` (новая строка реестра, привязанная к проекту и папке).
 * Любые иные шаги (`for_each`, `set_participants`, `transition`, `notify`,
 * `post_message`, `link_records`, системные поля задач/писем) отклоняются (422).
 */
export function assertFolderActionsValid(actions: readonly FolderActionDef[]): void {
  const problems: { actionId: string; stepIndex: number; reason: string }[] = [];

  for (const action of actions) {
    action.rules.steps.forEach((step, stepIndex) => {
      switch (step.kind) {
        case 'create_tasks':
          if (step.place.kind !== 'same_folder') {
            problems.push({
              actionId: action.id,
              stepIndex,
              reason: `create_tasks_place_${step.place.kind}_unsupported`,
            });
          }
          return;
        case 'set_fields':
          if (step.target.subject.kind !== 'self') {
            problems.push({
              actionId: action.id,
              stepIndex,
              reason: 'set_fields_non_self_target_unsupported',
            });
            return;
          }
          if (step.writes.some((write) => customFieldIdOfKey(write.field) === null)) {
            problems.push({
              actionId: action.id,
              stepIndex,
              reason: 'folder_system_field_write_unsupported',
            });
          }
          return;
        case 'add_registry_row':
          return;
        default:
          problems.push({
            actionId: action.id,
            stepIndex,
            reason: `${step.kind}_unsupported`,
          });
      }
    });
  }

  if (problems.length > 0) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Folder action configuration contains unsupported steps',
      { problems },
      422,
    );
  }
}

/**
 * Проверяет целевые реестры в действиях (шаги `add_registry_row`, условия/проверки
 * `records` с `subject.kind === 'registry_rows'`) и показателях (`source.kind === 'registry_rows'`)
 * вида папки (#865): реестр обязан быть активным, а редактор без `workflow.manage`
 * обязан иметь право (`create` / `view`) на реестр (иначе 403 без оракула).
 */
export async function assertNodeKindRegistriesAllowed(
  registries: RegistryReader | undefined,
  tx: TransactionClient,
  cfg: {
    actions?: readonly FolderActionDef[];
    indicators?: readonly FolderIndicatorDef[];
    existingIndicators?: readonly FolderIndicatorDef[];
    customFields?: CustomFieldRegistry;
    sourceBindingPlaceId?: string;
    catalog?: Pick<
      ProcessCatalogReader,
      'canUseTaskTemplate' | 'isTypeVisibleFor' | 'taskVisibilityScope'
    >;
  },
  actor?: ProjectActor,
): Promise<void> {
  const restricted = actor !== undefined && !actor.permissions.includes(Permission.WORKFLOW_MANAGE);
  const templateIds = new Set<string>();
  for (const action of cfg.actions ?? []) {
    for (const step of action.rules.steps) {
      if (step.kind === 'create_tasks' && step.templateId) templateIds.add(step.templateId);
    }
  }
  if (restricted && templateIds.size > 0) {
    if (!cfg.catalog?.canUseTaskTemplate) {
      throw DomainException.forbidden('Task template access checker unavailable');
    }
    for (const templateId of templateIds) {
      if (!(await cfg.catalog.canUseTaskTemplate(templateId, actor, tx))) {
        throw DomainException.forbidden('Missing access to target task template');
      }
    }
  }
  const checks: { registryId: string; action: 'create' | 'view' }[] = [];
  const refFieldIds = new Set<string>();
  const refFieldNumbers = new Set<number>();
  const indIds = new Set<string>();
  const formulaRegIds = new Set<string>();
  const inspectSubject = (subject: unknown, where: unknown, isQuery = false): void => {
    if (restricted && isQuery && isOutsideProjectEditorQuerySubject(subject)) {
      throw DomainException.forbidden(
        'Record queries outside project/registry scope require workflow.manage permission',
      );
    }
    collectWhereIndicatorIds(where, indIds);
    const refFid = refFieldIdOfSubject(subject);
    if (refFid) refFieldIds.add(refFid);
    if (
      subject &&
      typeof subject === 'object' &&
      (subject as { kind?: unknown }).kind === 'registry_rows' &&
      typeof (subject as { registryId?: unknown }).registryId === 'string'
    ) {
      checks.push({ registryId: (subject as { registryId: string }).registryId, action: 'view' });
    }
  };
  for (const action of cfg.actions ?? []) {
    for (const cond of action.rules.conditions ?? []) {
      if (cond.kind === 'records') inspectSubject(cond.query.subject, cond.query.where, true);
    }
    for (const val of action.rules.validators ?? []) {
      if (val.kind === 'records') inspectSubject(val.query.subject, val.query.where, true);
    }
    for (const step of action.rules.steps) {
      if (step.kind === 'add_registry_row') {
        checks.push({ registryId: step.registryId, action: 'create' });
      }
      if ('target' in step && step.target) {
        inspectSubject(step.target.subject, step.target.where);
      }
      if ('condition' in step && step.condition && step.condition.kind === 'records') {
        inspectSubject(step.condition.query.subject, step.condition.query.where, true);
      }
    }
  }
  const allIndicators = [...(cfg.existingIndicators ?? []), ...(cfg.indicators ?? [])];
  const folderTaskTypeIdsToCheck = new Set<string>();
  const referencedFolderTaskIndicators: { ind: FolderIndicatorDef; typeIds: string[] }[] = [];
  for (const ind of cfg.indicators ?? []) {
    if (ind.source.kind === 'registry_rows') {
      checks.push({ registryId: ind.source.registryId, action: 'view' });
    } else if (ind.source.kind === 'folder_tasks') {
      const typeIds = collectIndicatorTaskTypeIds(ind);
      if (typeIds.length > 0) {
        for (const tid of typeIds) folderTaskTypeIdsToCheck.add(tid);
        referencedFolderTaskIndicators.push({ ind, typeIds });
      }
    }
  }
  for (const ind of allIndicators) {
    if (!indIds.has(ind.id)) continue;
    if (ind.source.kind === 'registry_rows') {
      checks.push({ registryId: ind.source.registryId, action: 'view' });
    } else if (ind.source.kind === 'folder_tasks') {
      const typeIds = collectIndicatorTaskTypeIds(ind);
      if (typeIds.length > 0) {
        for (const tid of typeIds) folderTaskTypeIdsToCheck.add(tid);
        referencedFolderTaskIndicators.push({ ind, typeIds });
      }
    }
  }
  // Защита целостности скрытых показателей `folder_tasks` (#469): редактор без `workflow.manage`
  // не может затирать/копировать показатели закрытых/restricted типов задач и ссылаться на них
  // (ни в `source.typeIds`, ни в `where` / `aggregate.match`).
  if (restricted && folderTaskTypeIdsToCheck.size > 0) {
    if (
      typeof cfg.catalog?.isTypeVisibleFor !== 'function' ||
      typeof cfg.catalog?.taskVisibilityScope !== 'function'
    ) {
      throw DomainException.forbidden('Process catalog reader unavailable');
    }
    const visScope = await cfg.catalog.taskVisibilityScope(actor.id);
    const restrictedSet = new Set(visScope.restrictedTypeIds);
    const visibleType = new Map<string, boolean>();
    for (const typeId of folderTaskTypeIdsToCheck) {
      const ok =
        !restrictedSet.has(typeId) && (await cfg.catalog.isTypeVisibleFor(typeId, actor.id));
      visibleType.set(typeId, ok);
    }
    for (const entry of referencedFolderTaskIndicators) {
      if (entry.typeIds.some((tid) => visibleType.get(tid) === false)) {
        throw DomainException.forbidden('No access to task type referenced by folder indicator');
      }
    }
  }
  collectFormulaRegistryLookupIds(cfg.actions, formulaRegIds);
  collectFormulaRegistryLookupIds(cfg.indicators, formulaRegIds);
  collectFormulaRefFieldNumbers(cfg.actions, refFieldNumbers);
  collectFormulaRefFieldNumbers(cfg.indicators, refFieldNumbers);
  if (refFieldIds.size > 0 || refFieldNumbers.size > 0 || cfg.sourceBindingPlaceId) {
    if (!cfg.customFields) {
      if (restricted) throw DomainException.forbidden('Custom field registry unavailable');
    } else {
      const defs = await cfg.customFields.definitions({}, tx);
      // Сначала соберём `ref_field` из формул привязок копируемой основы, затем резолвим номера в registryId.
      if (cfg.sourceBindingPlaceId) {
        for (const def of defs) {
          const bf = def.bindingFormulas?.[cfg.sourceBindingPlaceId];
          if (!bf) continue;
          collectFormulaRegistryLookupIds(bf, formulaRegIds);
          collectFormulaRefFieldNumbers(bf, refFieldNumbers);
        }
      }
      for (const def of defs) {
        const matched = refFieldIds.has(def.id) || refFieldNumbers.has(def.number);
        if (matched && def.type === 'registry_row') {
          const regId = (def.settings as { registryId?: unknown } | null)?.registryId;
          if (typeof regId === 'string') formulaRegIds.add(regId);
        }
      }
    }
  }
  for (const regId of formulaRegIds) checks.push({ registryId: regId, action: 'view' });
  if (checks.length === 0) return;
  if (!registries) {
    if (restricted) throw DomainException.forbidden('Registry reader unavailable');
    return;
  }
  const seen = new Set<string>();
  for (const { registryId, action } of checks) {
    const key = `${registryId}:${action}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (restricted) {
      const allowed =
        typeof registries.canAccessRegistryAction === 'function'
          ? await registries.canAccessRegistryAction(registryId, action, actor, tx)
          : action === 'view'
            ? await registries.canViewRegistry(registryId, actor)
            : false;
      if (!allowed) throw DomainException.forbidden('Missing access to target registry');
    } else if (!(await registries.existsActive(registryId, tx))) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Target registry does not exist or is archived',
        { registryId },
        422,
      );
    }
  }
}
