import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  Permission,
  TASK_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { NotificationsAccessRepository } from '../notifications-access.repository.js';
import { NotificationsService } from '../notifications.service.js';

interface AccessLostPayload {
  taskId?: string;
  removed?: string[];
  previousAssigneeId?: string | null;
  fields?: string[];
  projectId?: string | null;
  toState?: string | null;
}

/**
 * Потеря участия в задаче (#311), перенос задачи в закрытый проект (#1710) и закрытие
 * задачи закрытого проекта (#1794): снятым/внешним пользователям уведомления задачи
 * удаляются из журнала.
 */
@Injectable()
export class TaskAccessLostWriter {
  constructor(
    private readonly service: NotificationsService,
    private readonly featureFlags: FeatureFlagService,
    @Inject(TASK_CHAT_READER) private readonly tasks: TaskChatReader,
    @Optional() private readonly accessRepo?: NotificationsAccessRepository,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional()
    @Inject(ROLE_MEMBERSHIP_READER)
    private readonly roleMembership?: RoleMembershipReader,
  ) {}

  async handle(event: DomainEvent<AccessLostPayload>): Promise<void> {
    const { taskId, removed, previousAssigneeId, fields, projectId, toState } = event.payload;
    if (typeof taskId !== 'string') return;

    if (event.type === TASK_EVENTS.UPDATED) {
      await this.handleProjectTransfer(taskId, fields, projectId);
      return;
    }

    if (event.type === TASK_EVENTS.STAGE_CHANGED || event.type === TASK_EVENTS.STATUS_CHANGED) {
      if (toState === 'closed') {
        await this.purgeOutsideRoster(taskId, projectId);
      }
      return;
    }

    const candidates = [...(removed ?? []), ...(previousAssigneeId ? [previousAssigneeId] : [])];
    if (candidates.length === 0) return;
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const roster = await this.tasks.roster(taskId);
    // `roster.members` уже включает постановщика (отфильтрованного по секретному проекту).
    const stay = new Set(roster?.members.map((m) => m.userId) ?? []);
    const lost = [...new Set(candidates)].filter((id) => !stay.has(id));
    await this.service.purgeBySourceForUsers('task', taskId, lost);
  }

  /** При переносе задачи в закрытый проект очищает уведомления задачи у всех внешних пользователей. */
  private async handleProjectTransfer(
    taskId: string,
    fields?: string[],
    projectId?: string | null,
  ): Promise<void> {
    if (!Array.isArray(fields) || !fields.includes('projectId') || typeof projectId !== 'string') {
      return;
    }
    await this.purgeOutsideRoster(taskId, projectId);
  }

  /** Удаляет уведомления задачи у пользователей вне её актуального ростера и без `PROJECT_VIEW_SECRET`
   *  (для открытого проекта круг доступа не сужается; при закрытии задачи закрытого проекта
   *  `tasks.roster` отсекает внешних участников, #1794). */
  private async purgeOutsideRoster(taskId: string, projectId?: string | null): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const resolvedProjectId =
      typeof projectId === 'string'
        ? projectId
        : ((await this.tasks.projectIdAndClosed?.(taskId))?.projectId ?? null);
    if (!resolvedProjectId) return;
    const visibility = this.projects ? await this.projects.visibilityOf(resolvedProjectId) : null;
    if (visibility === 'open') return;

    const notified = (await this.accessRepo?.findUserIdsBySource('task', taskId)) ?? [];
    if (notified.length === 0) return;

    const [roster, secretHolders] = await Promise.all([
      this.tasks.roster(taskId),
      this.roleMembership?.holdersOf(Permission.PROJECT_VIEW_SECRET, undefined, { fresh: true }) ??
        Promise.resolve([]),
    ]);
    const stay = new Set([
      ...(roster?.members.map((m) => m.userId) ?? []),
      ...secretHolders.map((holder) => holder.id),
    ]);
    const lost = notified.filter((id) => !stay.has(id));
    if (lost.length > 0) {
      await this.service.purgeBySourceForUsers('task', taskId, lost);
    }
  }
}

@Injectable()
export class TaskParticipantsAccessLostHandler implements DomainEventHandler<AccessLostPayload> {
  static readonly eventType = TASK_EVENTS.PARTICIPANTS_CHANGED;
  constructor(private readonly writer: TaskAccessLostWriter) {}
  handle(event: DomainEvent<AccessLostPayload>): Promise<void> {
    return this.writer.handle(event);
  }
}

@Injectable()
export class TaskAssigneeAccessLostHandler implements DomainEventHandler<AccessLostPayload> {
  static readonly eventType = TASK_EVENTS.ASSIGNED;
  constructor(private readonly writer: TaskAccessLostWriter) {}
  handle(event: DomainEvent<AccessLostPayload>): Promise<void> {
    return this.writer.handle(event);
  }
}

/** Подписчик `task.updated`: очистка уведомлений при переносе задачи в закрытый проект. */
@Injectable()
export class TaskUpdatedAccessLostHandler implements DomainEventHandler<AccessLostPayload> {
  static readonly eventType = TASK_EVENTS.UPDATED;
  constructor(private readonly writer: TaskAccessLostWriter) {}
  handle(event: DomainEvent<AccessLostPayload>): Promise<void> {
    return this.writer.handle(event);
  }
}

/** Подписчик `task.stage_changed`: очистка уведомлений внешних при закрытии задачи закрытого проекта (#1794). */
@Injectable()
export class TaskStageChangedAccessLostHandler implements DomainEventHandler<AccessLostPayload> {
  static readonly eventType = TASK_EVENTS.STAGE_CHANGED;
  constructor(private readonly writer: TaskAccessLostWriter) {}
  handle(event: DomainEvent<AccessLostPayload>): Promise<void> {
    return this.writer.handle(event);
  }
}

/** Подписчик `task.status_changed`: очистка уведомлений внешних при закрытии задачи закрытого проекта (#1794). */
@Injectable()
export class TaskStatusChangedAccessLostHandler implements DomainEventHandler<AccessLostPayload> {
  static readonly eventType = TASK_EVENTS.STATUS_CHANGED;
  constructor(private readonly writer: TaskAccessLostWriter) {}
  handle(event: DomainEvent<AccessLostPayload>): Promise<void> {
    return this.writer.handle(event);
  }
}
