import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  Permission,
  type AuthUser,
  type FolderIndicatorValues,
  type NodeKind,
} from '@nodus/contracts';

import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  collectFormulaRefFieldNumbers,
  collectFormulaRegistryLookupIds,
  collectWhereIndicatorIds,
  refFieldIdOfSubject,
} from '../../../core/lists/registry-ast.helper.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  REGISTRY_READER,
  type RegistryReader,
} from '../../registries/ports/registry-reader.port.js';
import { TASK_REF_READER, type TaskRefReader } from '../../tasks/ports/task-ref-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { parseStoredIndicatorValues } from './folder-indicator-recalc.service.js';

/**
 * Гидратация, маскирование и фильтрация видимости показателей папки на чтении (#865, ADR-0042):
 * 1. Подтягивает свежие имена/цвета стадий батчем из `PROCESS_CATALOG_READER` и имена
 *    исполнителей из `USER_PROFILE_READER`.
 * 2. Проверяет права просмотра реестра (`REGISTRY_READER.canViewRegistry`, fail-closed):
 *    показатель закрытого реестра скрывается из выдачи и из SQL.
 * 3. Defense-in-depth по задачам: батчево перепроверяет `TASK_REF_READER.visibleForMany`
 *    для `pointer_task` (fail-closed) — защищает от окна фонового пересчёта при переводе
 *    типа задачи в `restricted`.
 * 4. Маскирует внутренности `actions` (`override`/`deciders`/`steps`) и скрытые показатели
 *    реестров в `NodeKind[]` для пользователей без `Permission.PROJECT_SETUP_MANAGE`.
 */
@Injectable()
export class FolderIndicatorHydratorService {
  constructor(
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Optional() @Inject(REGISTRY_READER) private readonly registries?: RegistryReader,
    @Optional() @Inject(TASK_REF_READER) private readonly taskRefs?: TaskRefReader,
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
  ) {}

  /** Множество id показателей, скрытых для пользователя из-за прав на реестр (fail-closed). */
  async hiddenIndicatorIds(user: AuthUser, kinds: readonly NodeKind[]): Promise<Set<string>> {
    const registryIds = new Set<string>();
    for (const kind of kinds) {
      for (const ind of kind.indicators ?? []) {
        if (ind.source.kind === 'registry_rows') registryIds.add(ind.source.registryId);
      }
    }
    if (registryIds.size === 0) return new Set();

    // Fail-closed: без реестрового порта все показатели на реестрах скрываются.
    if (!this.registries?.canViewRegistry) {
      const allRegistryIndicators = new Set<string>();
      for (const kind of kinds) {
        for (const ind of kind.indicators ?? []) {
          if (ind.source.kind === 'registry_rows') allRegistryIndicators.add(ind.id);
        }
      }
      return allRegistryIndicators;
    }

    const allowed = new Map<string, boolean>();
    await Promise.all(
      [...registryIds].map(async (registryId) => {
        const ok = await this.registries!.canViewRegistry(registryId, user);
        allowed.set(registryId, ok);
      }),
    );

    const hidden = new Set<string>();
    for (const kind of kinds) {
      for (const ind of kind.indicators ?? []) {
        if (ind.source.kind === 'registry_rows' && allowed.get(ind.source.registryId) === false) {
          hidden.add(ind.id);
        }
      }
    }
    return hidden;
  }

  /** Снять чувствительные детали `actions` (`override`/`deciders`/`steps`) и скрытые
   *  показатели реестров из каталога видов: показатели закрытых реестров скрываются
   *  также от пользователей с `project.setup.manage` без `workflow.manage`. */
  async sanitizeKindsForUser(user: AuthUser, kinds: readonly NodeKind[]): Promise<NodeKind[]> {
    const canManageSetup = user.permissions.includes(Permission.PROJECT_SETUP_MANAGE);
    const canManageWorkflow = user.permissions.includes(Permission.WORKFLOW_MANAGE);
    if (canManageSetup && canManageWorkflow) return [...kinds];
    const hidden = await this.hiddenIndicatorIds(user, kinds);
    if (canManageSetup) {
      // Редактору без `workflow.manage` скрываем показатели закрытых реестров и маскируем
      // внутренности действий, ссылающихся на недоступные реестры, шаблоны или скрытые показатели.
      const forbiddenActionIds = await this.forbiddenActionIdsForSetup(user, kinds, hidden);
      return kinds.map((kind) => ({
        ...kind,
        indicators: (kind.indicators ?? []).filter((ind) => !hidden.has(ind.id)),
        actions: (kind.actions ?? []).map((a) =>
          forbiddenActionIds.has(a.id) ? maskFolderAction(a) : a,
        ),
      }));
    }
    return kinds.map((kind) => ({
      ...kind,
      indicators: (kind.indicators ?? []).filter((ind) => !hidden.has(ind.id)),
      actions: (kind.actions ?? []).map(maskFolderAction),
    }));
  }

  /** Батчевая гидратация `indicatorValues` для списка папок (structure / folders list). */
  async hydrateMany(
    user: AuthUser,
    nodes: readonly { id: string; kindId: string; indicatorValues: unknown }[],
    kinds: readonly NodeKind[],
  ): Promise<Map<string, FolderIndicatorValues>> {
    const hidden = await this.hiddenIndicatorIds(user, kinds);
    const kindById = new Map(kinds.map((k) => [k.id, k]));

    const parsedByNode = new Map<string, FolderIndicatorValues>();
    const stageIds = new Set<string>();
    const assigneeIds = new Set<string>();
    const taskIds = new Set<string>();

    for (const node of nodes) {
      const kind = kindById.get(node.kindId);
      const allowedIds = new Set((kind?.indicators ?? []).map((i) => i.id));
      const stored = parseStoredIndicatorValues(node.indicatorValues);
      const filtered: FolderIndicatorValues = {};

      for (const [indId, value] of Object.entries(stored)) {
        if (!allowedIds.has(indId) || hidden.has(indId)) continue;
        filtered[indId] = value;
        if (value?.kind === 'pointer_task') {
          taskIds.add(value.taskId);
          stageIds.add(value.stageId);
          if (value.assigneeId) assigneeIds.add(value.assigneeId);
        }
      }
      parsedByNode.set(node.id, filtered);
    }

    const [stages, users, visibleTasks] = await Promise.all([
      stageIds.size > 0 ? this.catalog.stagesByIds([...stageIds]) : Promise.resolve([]),
      assigneeIds.size > 0 ? this.profiles.findRefs([...assigneeIds]) : Promise.resolve([]),
      // Defense-in-depth (fail-closed): скрываем pointer_task, если задача стала недоступна.
      taskIds.size > 0
        ? this.taskRefs
          ? this.taskRefs.visibleForMany([...taskIds], user)
          : Promise.resolve(new Set<string>())
        : Promise.resolve(new Set<string>()),
    ]);

    const stageById = new Map(stages.map((s) => [s.id, s]));
    const userById = new Map(users.map((u) => [u.id, u.displayName]));

    const result = new Map<string, FolderIndicatorValues>();
    for (const [nodeId, map] of parsedByNode) {
      const next: FolderIndicatorValues = {};
      for (const [indId, value] of Object.entries(map)) {
        if (value?.kind === 'pointer_task') {
          if (!visibleTasks.has(value.taskId)) continue;
          const freshStage = stageById.get(value.stageId);
          next[indId] = {
            ...value,
            stageName: freshStage?.name ?? value.stageName,
            stageColor: freshStage?.color ?? value.stageColor,
            assigneeName: value.assigneeId ? (userById.get(value.assigneeId) ?? null) : null,
          };
        } else {
          next[indId] = value;
        }
      }
      result.set(nodeId, next);
    }
    return result;
  }

  /**
   * Множество id действий видов папок, опирающихся на закрытые для пользователя реестры
   * (через `add_registry_row`, `registry_rows`, `step.condition`/`step.target`, `ind.<id>`,
   * `registry_lookup` или `ref_field` атрибута `registry_row`).
   */
  private async forbiddenActionIdsForSetup(
    user: AuthUser,
    kinds: readonly NodeKind[],
    hiddenIndicators: ReadonlySet<string>,
  ): Promise<Set<string>> {
    const allActions = kinds.flatMap((k) => k.actions ?? []);
    if (allActions.length === 0) return new Set();
    const collected = allActions.map((action) => ({
      id: action.id,
      refs: extractActionRegistryRefs(action),
    }));
    const allRefIds = new Set<string>();
    const allRefNums = new Set<number>();
    for (const item of collected) {
      for (const id of item.refs.refFieldIds) allRefIds.add(id);
      for (const num of item.refs.refFieldNumbers) allRefNums.add(num);
    }
    const refIdToReg = new Map<string, string>();
    const refNumToReg = new Map<number, string>();
    const missingCustomFields = (allRefIds.size > 0 || allRefNums.size > 0) && !this.customFields;
    if ((allRefIds.size > 0 || allRefNums.size > 0) && this.customFields) {
      const defs = await this.customFields.definitions({});
      for (const def of defs) {
        if (def.type !== 'registry_row') continue;
        const regId = (def.settings as { registryId?: unknown } | null)?.registryId;
        if (typeof regId !== 'string') continue;
        if (allRefIds.has(def.id)) refIdToReg.set(def.id, regId);
        if (allRefNums.has(def.number)) refNumToReg.set(def.number, regId);
      }
    }
    const allRegIds = new Set<string>();
    const allTemplateIds = new Set<string>();
    const perActionRegs = new Map<string, Set<string>>();
    const forbiddenActions = new Set<string>();
    for (const { id, refs } of collected) {
      // Fail-closed: без реестра пользовательских полей нельзя проверить, ссылается ли ref_field на закрытый реестр.
      if (missingCustomFields && (refs.refFieldIds.size > 0 || refs.refFieldNumbers.size > 0)) {
        forbiddenActions.add(id);
      }
      for (const tid of refs.templateIds) allTemplateIds.add(tid);
      for (const indId of refs.indicatorIds) {
        if (hiddenIndicators.has(indId)) forbiddenActions.add(id);
      }
      const regs = new Set<string>(refs.registryIds);
      for (const fid of refs.refFieldIds) {
        const regId = refIdToReg.get(fid);
        if (regId) regs.add(regId);
      }
      for (const num of refs.refFieldNumbers) {
        const regId = refNumToReg.get(num);
        if (regId) regs.add(regId);
      }
      perActionRegs.set(id, regs);
      for (const regId of regs) allRegIds.add(regId);
    }
    // Fail-closed по шаблонам задач `create_tasks`: если у редактора нет доступа к шаблону,
    // маскируем внутренности действия, чтобы не раскрывать конфиденциальные/закрытые типы задач.
    if (allTemplateIds.size > 0) {
      const forbiddenTemplates = new Set<string>();
      if (typeof this.catalog.canUseTaskTemplate !== 'function') {
        for (const tid of allTemplateIds) forbiddenTemplates.add(tid);
      } else {
        await Promise.all(
          [...allTemplateIds].map(async (tid) => {
            if (!(await this.catalog.canUseTaskTemplate!(tid, user))) {
              forbiddenTemplates.add(tid);
            }
          }),
        );
      }
      for (const { id, refs } of collected) {
        for (const tid of refs.templateIds) {
          if (forbiddenTemplates.has(tid)) forbiddenActions.add(id);
        }
      }
    }
    if (allRegIds.size === 0) return forbiddenActions;
    const forbiddenRegs = new Set<string>();
    if (!this.registries?.canViewRegistry) {
      for (const regId of allRegIds) forbiddenRegs.add(regId);
    } else {
      await Promise.all(
        [...allRegIds].map(async (registryId) => {
          if (!(await this.registries!.canViewRegistry(registryId, user))) {
            forbiddenRegs.add(registryId);
          }
        }),
      );
    }
    for (const [actionId, regs] of perActionRegs) {
      for (const regId of regs) {
        if (forbiddenRegs.has(regId)) forbiddenActions.add(actionId);
      }
    }
    return forbiddenActions;
  }
}

/** Возвращает безопасную проекцию действия вида папки без чувствительных правил и формы. */
function maskFolderAction(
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
function extractActionRegistryRefs(action: NonNullable<NodeKind['actions']>[number]) {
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
