import { Inject, Injectable } from '@nestjs/common';
import { PROJECT_EVENTS, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  PROJECT_CHAT_READER,
  PROJECT_READER,
  type ProjectChatReader,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import { NotificationsService } from '../notifications.service.js';

interface ProjectAccessLostPayload {
  projectId?: string;
  changedUserIds?: string[];
  changes?: { userId?: string; action?: string }[];
  visibility?: 'open' | 'secret';
}

/**
 * Очистка уведомлений секретного проекта при потере доступа (#1416, AUD-011):
 * если сотрудника сняли с секретного проекта (ручное исключение, снятие
 * помощника/руководителя, пересчёт состава по задачам или перевод в секретный),
 * его уведомления с `source_type = 'project'` по этому проекту удаляются —
 * в `GET /notifications` не остаются `projectId`, название проекта и стадии.
 * Для открытых проектов доступ сохраняется, поэтому журнал не трогаем.
 */
@Injectable()
export class ProjectAccessLostWriter {
  constructor(
    private readonly service: NotificationsService,
    private readonly featureFlags: FeatureFlagService,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(PROJECT_CHAT_READER) private readonly projectChat: ProjectChatReader,
  ) {}

  async handle(event: DomainEvent<ProjectAccessLostPayload>): Promise<void> {
    const { projectId, changedUserIds, changes, visibility: payloadVisibility } = event.payload;
    if (typeof projectId !== 'string') return;
    const removedFromChanges = (changes ?? [])
      .filter((c) => c.action === 'removed' && typeof c.userId === 'string')
      .map((c) => c.userId as string);
    const candidates = [
      ...new Set([
        ...removedFromChanges,
        ...(changedUserIds ?? []).filter((id): id is string => typeof id === 'string'),
      ]),
    ];
    if (candidates.length === 0) return;
    if (!(await this.featureFlags.isEnabled('notifications'))) return;

    const visibility = payloadVisibility ?? (await this.projects.visibilityOf(projectId));
    // Утечка возможна только для секретного или уже удалённого проекта.
    if (visibility === 'open') return;

    const roster = await this.projectChat.roster(projectId);
    const stay = new Set<string>(roster ? [roster.managerId, ...roster.memberIds] : []);
    const lost = candidates.filter((id) => !stay.has(id));
    if (lost.length === 0) return;
    await this.service.purgeBySourceForUsers('project', projectId, lost);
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
