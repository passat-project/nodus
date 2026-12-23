import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  DIRECTORY_EVENTS,
  Permission,
  PROJECT_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
  type RoleAccessChangedPayload,
} from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import {
  PROJECT_CHAT_READER,
  PROJECT_READER,
  type ProjectChatReader,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import {
  TASK_PROJECT_READER,
  type TaskProjectReader,
} from '../../tasks/ports/task-project-reader.port.js';
import { NotificationsAccessRepository } from '../notifications-access.repository.js';
import { NotificationsService } from '../notifications.service.js';

interface ProjectAccessLostPayload {
  projectId?: string;
  changedUserIds?: string[];
  changes?: { userId?: string; action?: string }[];
  visibility?: 'open' | 'secret';
  reason?: string;
  fields?: string[];
}

/**
 * Очистка уведомлений секретного проекта и его задач при потере доступа (#1416, AUD-011):
 * - при снятии сотрудника с секретного проекта или переводе `open → secret` пакетно
 *   очищаются уведомления `project` и `task` (без N+1 транзакций и шторма `notification.read`);
 * - при отзыве права `PROJECT_VIEW_SECRET` (`ROLE_ACCESS_CHANGED`) очищаются уведомления
 *   секретных проектов и их задач у пользователей вне актуального состава.
 */
@Injectable()
export class ProjectAccessLostWriter {
  constructor(
    private readonly service: NotificationsService,
    private readonly featureFlags: FeatureFlagService,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(PROJECT_CHAT_READER) private readonly projectChat: ProjectChatReader,
    @Optional() private readonly accessRepo?: NotificationsAccessRepository,
    @Optional() @Inject(TASK_PROJECT_READER) private readonly taskProjects?: TaskProjectReader,
    @Optional()
    @Inject(ROLE_MEMBERSHIP_READER)
    private readonly roleMembership?: RoleMembershipReader,
  ) {}

  async handle(event: DomainEvent<ProjectAccessLostPayload>): Promise<void> {
    const {
      projectId,
      changedUserIds,
      changes,
      visibility: payloadVisibility,
      reason,
      fields,
    } = event.payload;
    if (typeof projectId !== 'string') return;

    const isVisibilityTransition =
      reason === 'visibility' ||
      (event.type === PROJECT_EVENTS.UPDATED &&
        Array.isArray(fields) &&
        fields.includes('visibility'));

    if (event.type === PROJECT_EVENTS.UPDATED && !isVisibilityTransition) return;

    const removedFromChanges = (changes ?? [])
      .filter((c) => c.action === 'removed' && typeof c.userId === 'string')
      .map((c) => c.userId as string);
    const eventCandidates = [
      ...new Set([
        ...removedFromChanges,
        ...(changedUserIds ?? []).filter((id): id is string => typeof id === 'string'),
      ]),
    ];
    if (!isVisibilityTransition && eventCandidates.length === 0) return;
    if (!(await this.featureFlags.isEnabled('notifications'))) return;

    const visibility = payloadVisibility ?? (await this.projects.visibilityOf(projectId));
    // Очистка требуется только для секретного или уже удалённого проекта.
    if (visibility === 'open') return;

    const [roster, secretHolders] = await Promise.all([
      this.projectChat.roster(projectId),
      this.roleMembership?.holdersOf(Permission.PROJECT_VIEW_SECRET, undefined, { fresh: true }) ??
        Promise.resolve([]),
    ]);
    const stay = new Set<string>([
      ...(roster ? [roster.managerId, ...roster.memberIds] : []),
      ...secretHolders.map((holder) => holder.id),
    ]);

    const projectCandidates = isVisibilityTransition
      ? [
          ...new Set([
            ...eventCandidates,
            ...((await this.accessRepo?.findUserIdsBySource('project', projectId)) ?? []),
          ]),
        ]
      : eventCandidates;

    const lostProject = projectCandidates.filter((id) => !stay.has(id));
    if (lostProject.length > 0) {
      await this.service.purgeBySourceForUsers('project', projectId, lostProject);
    }

    // Пакетная очистка уведомлений задач проекта (один батч-поиск + одна батч-транзакция).
    const taskIds = (await this.taskProjects?.taskIdsOfProject?.(projectId)) ?? [];
    if (taskIds.length === 0) return;

    if (isVisibilityTransition) {
      const usersByTask =
        (await this.accessRepo?.findUserIdsBySources('task', taskIds)) ??
        new Map<string, string[]>();
      const lostUsers = new Set<string>(eventCandidates.filter((id) => !stay.has(id)));
      const affectedTaskIds: string[] = [];
      for (const [taskId, users] of usersByTask) {
        const lost = users.filter((id) => !stay.has(id));
        if (lost.length > 0) {
          affectedTaskIds.push(taskId);
          for (const uid of lost) lostUsers.add(uid);
        }
      }
      if (affectedTaskIds.length > 0 && lostUsers.size > 0) {
        await this.service.purgeBySourcesForUsers('task', affectedTaskIds, [...lostUsers]);
      }
      return;
    }

    const lostUsers = eventCandidates.filter((id) => !stay.has(id));
    if (lostUsers.length > 0) {
      // При снятии с закрытого проекта сохраняем уведомления по активным задачам,
      // где пользователь остаётся прямым участником; пользователей без активных задач
      // очищаем одним пакетным вызовом без N+1 транзакций (#1794).
      if (this.taskProjects?.activeParticipantTaskIds) {
        const keepByUser = await this.taskProjects.activeParticipantTaskIds(projectId, lostUsers);
        const fullPurgeUsers: string[] = [];
        for (const userId of lostUsers) {
          const keep = keepByUser.get(userId);
          if (!keep || keep.size === 0) {
            fullPurgeUsers.push(userId);
            continue;
          }
          const toPurge = taskIds.filter((tid) => !keep.has(tid));
          if (toPurge.length > 0) {
            await this.service.purgeByUserSources('task', userId, toPurge);
          }
        }
        if (fullPurgeUsers.length > 0) {
          await this.service.purgeBySourcesForUsers('task', taskIds, fullPurgeUsers);
        }
      } else {
        await this.service.purgeBySourcesForUsers('task', taskIds, lostUsers);
      }
    }
  }

  /** Загружает составы только тех проектов из списка, которые не являются открытыми. */
  private async loadSecretProjectRosters(
    projectIds: readonly string[],
  ): Promise<Map<string, Set<string>>> {
    const rosters = new Map<string, Set<string>>();
    for (const projectId of projectIds) {
      const visibility = await this.projects.visibilityOf(projectId);
      if (visibility === 'open') continue;
      const roster = await this.projectChat.roster(projectId);
      rosters.set(projectId, new Set(roster ? [roster.managerId, ...roster.memberIds] : []));
    }
    return rosters;
  }

  /** Очищает уведомления секретных проектов и их задач при отзыве права `PROJECT_VIEW_SECRET`. */
  async handleRoleAccessChanged(event: DomainEvent<RoleAccessChangedPayload>): Promise<void> {
    if (!this.accessRepo || !this.roleMembership) return;
    const userIds = [
      ...new Set(
        (event.payload.userIds ?? []).filter((id): id is string => typeof id === 'string'),
      ),
    ];
    if (userIds.length === 0) return;
    if (!(await this.featureFlags.isEnabled('notifications'))) return;

    // Отбираем только тех пользователей из события, у которых НЕТ свежего права `PROJECT_VIEW_SECRET`.
    const withoutSecretPerm: string[] = [];
    for (const userId of userIds) {
      const perms = await this.roleMembership.effectivePermissions(userId, undefined, {
        fresh: true,
      });
      if (!perms.includes(Permission.PROJECT_VIEW_SECRET)) withoutSecretPerm.push(userId);
    }
    if (withoutSecretPerm.length === 0) return;

    // Читаем и проектные, и задачные уведомления: пользователь мог получать только уведомления задач секретного проекта.
    const [projectPairs, taskPairs] = await Promise.all([
      this.accessRepo.findSourceIdsByUsers('project', withoutSecretPerm),
      this.taskProjects?.projectIdsOf
        ? this.accessRepo.findSourceIdsByUsers('task', withoutSecretPerm)
        : Promise.resolve([]),
    ]);
    if (projectPairs.length === 0 && taskPairs.length === 0) return;

    const taskToProject =
      taskPairs.length > 0 && this.taskProjects?.projectIdsOf
        ? await this.taskProjects.projectIdsOf(taskPairs.map((pair) => pair.sourceId))
        : new Map<string, string>();

    const projectIds = [
      ...new Set([...projectPairs.map((pair) => pair.sourceId), ...taskToProject.values()]),
    ];
    if (projectIds.length === 0) return;

    const secretProjectRosters = await this.loadSecretProjectRosters(projectIds);
    if (secretProjectRosters.size === 0) return;

    const lostProjectsByUser = new Map<string, string[]>();
    for (const pair of projectPairs) {
      const roster = secretProjectRosters.get(pair.sourceId);
      if (!roster || roster.has(pair.userId)) continue;
      const list = lostProjectsByUser.get(pair.userId);
      if (list) list.push(pair.sourceId);
      else lostProjectsByUser.set(pair.userId, [pair.sourceId]);
    }

    // Для закрытых проектов, по которым реально есть задачные уведомления,
    // одним батч-запросом загружаем активные задачи прямых участников (без N+1, #1794).
    const secretTaskProjectIds = [
      ...new Set([...taskToProject.values()].filter((pid) => secretProjectRosters.has(pid))),
    ];
    let activeKeepByProject = new Map<string, Map<string, Set<string>>>();
    if (secretTaskProjectIds.length > 0) {
      if (this.taskProjects?.activeParticipantTaskIdsByProjects) {
        activeKeepByProject = await this.taskProjects.activeParticipantTaskIdsByProjects(
          secretTaskProjectIds,
          withoutSecretPerm,
        );
      } else if (this.taskProjects?.activeParticipantTaskIds) {
        for (const projectId of secretTaskProjectIds) {
          activeKeepByProject.set(
            projectId,
            await this.taskProjects.activeParticipantTaskIds(projectId, withoutSecretPerm),
          );
        }
      }
    }

    const lostTasksByUser = new Map<string, Set<string>>();
    for (const pair of taskPairs) {
      const projectId = taskToProject.get(pair.sourceId);
      if (!projectId) continue;
      const roster = secretProjectRosters.get(projectId);
      if (!roster || roster.has(pair.userId)) continue;
      if (activeKeepByProject.get(projectId)?.get(pair.userId)?.has(pair.sourceId)) continue;
      const set = lostTasksByUser.get(pair.userId);
      if (set) set.add(pair.sourceId);
      else lostTasksByUser.set(pair.userId, new Set([pair.sourceId]));
    }

    for (const [userId, lostProjects] of lostProjectsByUser) {
      await this.service.purgeByUserSources('project', userId, lostProjects);
      // Fallback, если провайдер не поддерживает батч-резолв `projectIdsOf`.
      if (!this.taskProjects?.projectIdsOf && this.taskProjects?.taskIdsOfProject) {
        const fallbackTasks = lostTasksByUser.get(userId) ?? new Set<string>();
        for (const projectId of lostProjects) {
          for (const taskId of await this.taskProjects.taskIdsOfProject(projectId)) {
            fallbackTasks.add(taskId);
          }
        }
        if (fallbackTasks.size > 0) lostTasksByUser.set(userId, fallbackTasks);
      }
    }

    for (const [userId, lostTasks] of lostTasksByUser) {
      if (lostTasks.size > 0) {
        await this.service.purgeByUserSources('task', userId, [...lostTasks]);
      }
    }
  }
}

/** Подписчик `project.participants_changed`: ручное исключение и перевод в секретный. */
@Injectable()
export class ProjectParticipantsAccessLostHandler implements DomainEventHandler<ProjectAccessLostPayload> {
  static readonly eventType = PROJECT_EVENTS.PARTICIPANTS_CHANGED;
  constructor(private readonly writer: ProjectAccessLostWriter) {}
  handle(event: DomainEvent<ProjectAccessLostPayload>): Promise<void> {
    return this.writer.handle(event);
  }
}

/** Подписчик `project.roster_synced`: автоматический пересчёт состава проекта. */
@Injectable()
export class ProjectRosterSyncedAccessLostHandler implements DomainEventHandler<ProjectAccessLostPayload> {
  static readonly eventType = PROJECT_EVENTS.ROSTER_SYNCED;
  constructor(private readonly writer: ProjectAccessLostWriter) {}
  handle(event: DomainEvent<ProjectAccessLostPayload>): Promise<void> {
    return this.writer.handle(event);
  }
}

/** Подписчик `project.updated`: смена видимости проекта (включая переход без изменений списка участников). */
@Injectable()
export class ProjectUpdatedAccessLostHandler implements DomainEventHandler<ProjectAccessLostPayload> {
  static readonly eventType = PROJECT_EVENTS.UPDATED;
  constructor(private readonly writer: ProjectAccessLostWriter) {}
  handle(event: DomainEvent<ProjectAccessLostPayload>): Promise<void> {
    return this.writer.handle(event);
  }
}

/** Подписчик `directory.role.access_changed`: очистка уведомлений секретных проектов при отзыве `PROJECT_VIEW_SECRET`. */
@Injectable()
export class ProjectRoleAccessLostHandler implements DomainEventHandler<RoleAccessChangedPayload> {
  static readonly eventType = DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED;
  constructor(private readonly writer: ProjectAccessLostWriter) {}
  handle(event: DomainEvent<RoleAccessChangedPayload>): Promise<void> {
    return this.writer.handleRoleAccessChanged(event);
  }
}
