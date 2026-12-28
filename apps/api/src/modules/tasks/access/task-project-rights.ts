import { Inject, Injectable, Optional } from '@nestjs/common';
import { Permission, type TaskAccess, type WorkflowActorRole } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../../core/ports/org-structure.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import {
  buildTaskAccessOptions,
  hasDepartmentWritePermission,
  taskAccess,
  type TaskAccessOptions,
  type TaskRoleFacts,
} from './task-access.js';

/**
 * Права руководства проекта на задачи (#52 Р12, вердикт 29.10):
 * руководитель и помощники проекта получают уровень постановщика на все
 * его задачи — закрывать забытые, удалять ненужные, править поля. Роль
 * `creator` в терминах ролей задачи/движка — единая точка: переходы,
 * гейты, правка и удаление меряют одни и те же роли. Порт нейтрален при
 * выключенном флаге `projects` (supervisor=false, I10).
 */
@Injectable()
export class TaskProjectRights {
  constructor(
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Optional() @Inject(ORG_STRUCTURE_READER) private readonly org?: OrgStructureReader,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
  ) {}

  /** Добавляет роль постановщика, если актёр руководит проектом задачи (поддерживает `tx`). */
  async supplement(
    roles: Set<WorkflowActorRole>,
    actorId: string,
    projectId: string | null,
    tx?: TransactionClient,
  ): Promise<Set<WorkflowActorRole>> {
    if (!projectId) return roles;
    const { supervisor } = await this.projects.projectTaskRights(actorId, projectId, tx);
    if (supervisor) roles.add('creator');
    return roles;
  }

  /** Возвращает `true`, если задача относится к закрытому проекту, где у актора
   *  нет рабочей роли (наблюдатель проекта или внешний гость без пары
   *  `project.manage + project.view_secret`), чтобы права отдела
   *  (`task.edit_department`/`delete_department`) не обходили ограничения закрытого
   *  проекта (#1961, ADR-0030). */
  async isSecretProjectReadOnly(
    actor: { id: string; permissions: readonly string[] },
    projectId: string | null,
    tx?: TransactionClient,
  ): Promise<boolean> {
    if (!projectId) return false;
    if (
      actor.permissions.includes(Permission.PROJECT_MANAGE) &&
      actor.permissions.includes(Permission.PROJECT_VIEW_SECRET)
    ) {
      return false;
    }
    if (typeof this.projects.visibilityOf !== 'function') return false;
    const visibility = await this.projects.visibilityOf(projectId, tx);
    if (visibility !== 'secret') return false;
    if (typeof this.projects.rolesIn !== 'function') return true;
    const rolesMap = await this.projects.rolesIn(actor.id, [projectId], tx);
    const memberRoles = rolesMap[projectId] ?? [];
    return !memberRoles.some((role) => role !== 'observer');
  }

  /** Единая сборка `TaskAccessOptions` для расчёта прав задачи (лениво добирает
   *  `departmentPeerIds`/`restrictedTypeIds` и проверяет read-only секретный проект
   *  только при наличии прав отдела, без лишних запросов для 99% пользователей, #1961). */
  async accessOptions(
    actor: { id: string; permissions: readonly string[] },
    task: TaskRoleFacts & {
      projectId?: string | null;
      systemState?: string;
      confidential?: boolean;
      typeId?: string | null;
    },
    viewer?: {
      departmentPeerIds?: readonly string[];
      restrictedTypeIds?: readonly string[];
    },
    tx?: TransactionClient,
  ): Promise<TaskAccessOptions> {
    let effectiveViewer = viewer;
    if (
      !effectiveViewer &&
      hasDepartmentWritePermission(actor.permissions) &&
      !actor.permissions.includes(Permission.TASK_MANAGE_ANY) &&
      !task.confidential
    ) {
      const [departmentPeerIds, typeVis] = await Promise.all([
        typeof this.org?.departmentColleagueIds === 'function'
          ? this.org.departmentColleagueIds(actor.id, tx)
          : Promise.resolve<string[]>([]),
        this.catalog?.taskVisibilityScope
          ? this.catalog.taskVisibilityScope(actor.id, tx)
          : Promise.resolve({ restrictedTypeIds: [] as string[], allowedRestrictedTypeIds: [] }),
      ]);
      effectiveViewer = {
        departmentPeerIds,
        restrictedTypeIds: typeVis.restrictedTypeIds,
      };
    }
    const base = buildTaskAccessOptions(task, effectiveViewer, false);
    if (
      base.inActorDepartment &&
      !base.confidential &&
      !base.restrictedForActor &&
      hasDepartmentWritePermission(actor.permissions) &&
      task.projectId
    ) {
      const secretProjectReadOnly = await this.isSecretProjectReadOnly(actor, task.projectId, tx);
      return { ...base, secretProjectReadOnly };
    }
    return base;
  }
}

/** Единая точка расчёта `TaskAccess` с безопасным фолбэком для моков без `accessOptions` (#1961). */
export async function resolveTaskAccess(
  projectRights: Pick<TaskProjectRights, 'accessOptions'> | undefined,
  actor: { id: string; permissions: readonly string[] },
  roles: ReadonlySet<WorkflowActorRole>,
  task: TaskRoleFacts & {
    projectId?: string | null;
    systemState?: string;
    confidential?: boolean;
    typeId?: string | null;
  },
  viewer?: {
    departmentPeerIds?: readonly string[];
    restrictedTypeIds?: readonly string[];
  },
  tx?: TransactionClient,
): Promise<TaskAccess> {
  const opts =
    typeof projectRights?.accessOptions === 'function'
      ? await projectRights.accessOptions(actor, task, viewer, tx)
      : buildTaskAccessOptions(task, viewer);
  return taskAccess(roles, actor.permissions, opts);
}
