import { Inject, Injectable } from '@nestjs/common';
import {
  DEFAULT_REGISTRY_ACCESS,
  Permission,
  registryAccessSchema,
  resolveRegistryViewerAccess,
  type RegistryAccess,
  type RegistryAccessActor,
  type RegistryViewerAccess,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../core/ports/org-structure.port.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import {
  PROJECT_READER,
  type ProjectActor,
  type ProjectReader,
} from '../projects/ports/project-reader.port.js';
import { TASK_REF_READER, type TaskRefReader } from '../tasks/ports/task-ref-reader.port.js';
import type { RegistryVisibilitySqlFilter } from './registry-rows.repository.js';

/** Безопасный разбор матрицы прав реестра из JSONB (с откатом на дефолт при старой схеме). */
export function parseRegistryAccess(raw: unknown): RegistryAccess {
  const parsed = registryAccessSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_REGISTRY_ACCESS;
}

/**
 * Сервис расчёта прав на реестры и видимости контекста строк (#636):
 * - объединяет роли (`ROLE_MEMBERSHIP_READER`) и управленческий отдел (`ORG_STRUCTURE_READER`);
 * - вычисляет `RegistryViewerAccess` единой функцией контракта;
 * - строит `RegistryVisibilitySqlFilter` (скрытые секретные проекты + скрытые задачи)
 *   для invoker-rights фильтрации списков, итогов, CSV, пикеров и ВПР.
 */
@Injectable()
export class RegistryAccessService {
  constructor(
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roles: RoleMembershipReader,
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(TASK_REF_READER) private readonly tasks: TaskRefReader,
  ) {}

  /** Собирает актора для проверки правил доступа реестра. */
  async resolveActor(actor: ProjectActor, tx?: TransactionClient): Promise<RegistryAccessActor> {
    const [roleIds, departmentId] = await Promise.all([
      this.roles.effectiveRoleIds(actor.id, tx),
      this.org.departmentOf(actor.id, tx),
    ]);
    return {
      userId: actor.id,
      departmentId,
      roleIds,
      canManage: actor.permissions.includes(Permission.WORKFLOW_MANAGE),
    };
  }

  /** Права пользователя на конкретный реестр. */
  viewerAccessFor(
    accessRaw: unknown,
    accessActor: RegistryAccessActor,
    appendOnly: boolean,
  ): RegistryViewerAccess {
    return resolveRegistryViewerAccess(parseRegistryAccess(accessRaw), accessActor, appendOnly);
  }

  /** Фильтр контекстной видимости (скрытые секретные проекты и скрытые задачи актора). */
  async resolveVisibilityFilter(
    actor: ProjectActor,
    opts: { fresh?: boolean } = {},
  ): Promise<RegistryVisibilitySqlFilter> {
    const [projectScope, hiddenTaskIds] = await Promise.all([
      opts.fresh ? this.projects.freshViewScopeFor(actor) : this.projects.viewScopeFor(actor),
      this.tasks.hiddenTaskIdsFor ? this.tasks.hiddenTaskIdsFor(actor) : Promise.resolve([]),
    ]);
    return {
      hiddenProjectIds: projectScope.hiddenProjectIds,
      hiddenTaskIds,
    };
  }

  /** Проверяет видимость конкретной строки по её `projectId` и `taskId` (для одиночного чтения/ссылок). */
  async isRowContextVisible(
    row: { projectId: string | null; taskId: string | null },
    actor: ProjectActor,
    opts: { fresh?: boolean } = {},
  ): Promise<boolean> {
    if (row.projectId) {
      const scope = opts.fresh
        ? await this.projects.freshViewScopeFor(actor)
        : await this.projects.viewScopeFor(actor);
      if (scope.hiddenProjectIds.includes(row.projectId)) return false;
    }
    if (row.taskId) {
      const visible = await this.tasks.visibleFor(row.taskId, actor);
      if (!visible) return false;
    }
    return true;
  }
}
