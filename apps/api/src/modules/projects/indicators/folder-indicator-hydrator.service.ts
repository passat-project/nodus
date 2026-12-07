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
import { collectFormulaRegistryLookupIds } from '../../../core/lists/registry-ast.helper.js';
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
      // внутренности действий, которые ссылаются на недоступные ему реестры.
      const forbiddenActionRegIds = await this.forbiddenActionRegistryIds(user, kinds);
      return kinds.map((kind) => ({
        ...kind,
        indicators: (kind.indicators ?? []).filter((ind) => !hidden.has(ind.id)),
        actions: (kind.actions ?? []).map((action) =>
          actionReferencesAnyRegistry(action, forbiddenActionRegIds)
            ? {
                id: action.id,
                name: action.name,
                display: action.display,
                sortOrder: action.sortOrder,
                rules: { deciders: [], conditions: [], validators: [], steps: [] },
                form: { enabled: false, fields: [], comment: 'hidden' as const },
              }
            : action,
        ),
      }));
    }
    return kinds.map((kind) => ({
      ...kind,
      indicators: (kind.indicators ?? []).filter((ind) => !hidden.has(ind.id)),
      actions: (kind.actions ?? []).map((action) => ({
        id: action.id,
        name: action.name,
        display: action.display,
        sortOrder: action.sortOrder,
        rules: { deciders: [], conditions: [], validators: [], steps: [] },
        form: { enabled: false, fields: [], comment: 'hidden' as const },
      })),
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

  /** Множество id реестров из действий видов папок, на которые у пользователя нет права просмотра. */
  private async forbiddenActionRegistryIds(
    user: AuthUser,
    kinds: readonly NodeKind[],
  ): Promise<Set<string>> {
    const regIds = new Set<string>();
    for (const kind of kinds) {
      for (const action of kind.actions ?? []) {
        collectActionRegistryIds(action, regIds);
      }
    }
    if (regIds.size === 0) return new Set();
    if (!this.registries?.canViewRegistry) return regIds;
    const forbidden = new Set<string>();
    await Promise.all(
      [...regIds].map(async (registryId) => {
        if (!(await this.registries!.canViewRegistry(registryId, user))) {
          forbidden.add(registryId);
        }
      }),
    );
    return forbidden;
  }
}

/** Собирает все `registryId`, упомянутые в действии папки (шаги, `registry_rows`, `registry_lookup`). */
function collectActionRegistryIds(
  action: NonNullable<NodeKind['actions']>[number],
  out: Set<string>,
): void {
  for (const step of action.rules.steps ?? []) {
    if (step.kind === 'add_registry_row') out.add(step.registryId);
  }
  for (const cond of action.rules.conditions ?? []) {
    if (cond.kind === 'records' && cond.query.subject.kind === 'registry_rows') {
      out.add(cond.query.subject.registryId);
    }
  }
  for (const val of action.rules.validators ?? []) {
    if (val.kind === 'records' && val.query.subject.kind === 'registry_rows') {
      out.add(val.query.subject.registryId);
    }
  }
  collectFormulaRegistryLookupIds(action, out);
}

/** Проверяет, ссылается ли действие папки на какой-либо из запрещённых реестров. */
function actionReferencesAnyRegistry(
  action: NonNullable<NodeKind['actions']>[number],
  forbidden: ReadonlySet<string>,
): boolean {
  if (forbidden.size === 0) return false;
  const ids = new Set<string>();
  collectActionRegistryIds(action, ids);
  for (const id of ids) {
    if (forbidden.has(id)) return true;
  }
  return false;
}
