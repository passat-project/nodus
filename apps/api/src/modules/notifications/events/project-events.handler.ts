import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PROJECT_EVENTS, ui, type DomainEvent, type NotificationKind } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { KIND_PRIORITY } from '../priority-resolver.js';
import { NotificationsRepository } from '../notifications.repository.js';
import { NotificationsService } from '../notifications.service.js';
import { dispatchCreatedNotifications, resolveBatchMasked } from './dispatch-batch.helper.js';

export interface ProjectStageNotice {
  userId: string;
  kind: NotificationKind;
  subjectTitle: string;
  preview: string;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const ids = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/**
 * Чистая функция адресатов уведомлений при смене стадии проекта (#1416):
 * - миграция публикации маршрута (`workflow_migration`) — без уведомлений;
 * - если на новой стадии ждут ручной кнопки (`awaitingUserIds`) → `project.action_required`
 *   (для ручного перехода исключаем самого нажавшего; при авто-вехе — не исключаем);
 * - если переход выполнен автоматикой (`automation === true`) → руководству
 *   (`managerId` + `assistantIds`), не попавшему в `awaitingUserIds`, шлём тихое
 *   `project.stage_changed` (`low`).
 */
export function projectStageNotices(
  payload: Record<string, unknown>,
  actorId: string | null,
): ProjectStageNotice[] {
  if (payload.cause === 'workflow_migration') return [];
  const projectName = str(payload.projectName)?.trim() || '';
  const toStageName = str(payload.toStageName)?.trim() || '';
  const subjectTitle = (projectName || ui.notifications.defaultProjectTitle).slice(0, 200);
  const previewOf = (kind: NotificationKind) => {
    const base = ui.notifications.reasonByKind[kind];
    return (toStageName ? `${base}: «${toStageName}»` : base).slice(0, 200);
  };
  const isAutomation = payload.automation === true;
  const out = new Map<string, ProjectStageNotice>();

  for (const userId of ids(payload.awaitingUserIds)) {
    if (!isAutomation && userId === actorId) continue;
    out.set(userId, {
      userId,
      kind: 'project.action_required',
      subjectTitle,
      preview: previewOf('project.action_required'),
    });
  }
  if (isAutomation) {
    const mgmt = new Set<string>();
    const managerId = str(payload.managerId);
    if (managerId) mgmt.add(managerId);
    for (const id of ids(payload.assistantIds)) mgmt.add(id);
    for (const userId of mgmt) {
      if (!out.has(userId)) {
        out.set(userId, {
          userId,
          kind: 'project.stage_changed',
          subjectTitle,
          preview: previewOf('project.stage_changed'),
        });
      }
    }
  }
  return [...out.values()];
}

/**
 * Подписчик `project.stage_changed` в `NotificationsModule` (#1416):
 * уведомляет руководство проекта о наступлении стадии с ручной кнопкой
 * (`project.action_required`) и об автоматической смене стадии по схеме
 * (`project.stage_changed`, приоритет `low`).
 */
@Injectable()
export class ProjectStageNotifyHandler {
  static readonly eventType = PROJECT_EVENTS.STAGE_CHANGED;

  constructor(
    private readonly repo: NotificationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly featureFlags: FeatureFlagService,
    private readonly notifications: NotificationsService,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const projectId = event.payload.projectId;
    if (typeof projectId !== 'string') return;
    const notices = projectStageNotices(event.payload, event.actorId);
    if (notices.length === 0) return;
    const actorId = event.payload.automation === true ? null : event.actorId;
    const masked = await resolveBatchMasked(this.notifications, {
      sourceType: 'project',
      sourceId: projectId,
    });
    await this.txRunner.run(async (tx) => {
      const created = await this.repo.createFromEvent(
        notices.map((n) => ({
          id: randomUUID(),
          user_id: n.userId,
          priority: KIND_PRIORITY[n.kind],
          kind: n.kind,
          source_type: 'project',
          source_id: projectId,
          source_seq: 0n,
          actor_id: actorId,
          preview: n.preview,
          subject_title: n.subjectTitle,
          urgent_text: null,
          conversation_id: null,
          conversation_title: null,
          message_id: null,
          thread_root_id: null,
          event_id: event.id,
        })),
        tx,
      );
      await dispatchCreatedNotifications({
        tx,
        created,
        service: this.notifications,
        repo: this.repo,
        eventBus: this.eventBus,
        actorId,
        actorName: null,
        sourceType: 'project',
        masked,
        aggregateId: projectId,
      });
    });
  }
}
