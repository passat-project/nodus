import { randomUUID } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import {
  isFinalState,
  TASK_EVENTS,
  type DomainEvent,
  type NotificationKind,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { KIND_PRIORITY } from '../priority-resolver.js';
import { NotificationsRepository } from '../notifications.repository.js';
import { NotificationsService } from '../notifications.service.js';
import { taskNotices } from '../task-notifications.js';
import { UrgentRepeatQueue } from '../urgent-repeat.queue.js';
import { dispatchCreatedNotifications, resolveBatchMasked } from './dispatch-batch.helper.js';

/** Устаревающие рабочие уведомления задачи, которые гасятся автоматически при её закрытии/отмене (#2021). */
const TASK_CLOSE_OBSOLETE_KINDS: readonly NotificationKind[] = [
  'action.deadline',
  'task.deadline_soon',
  'action.assignment',
  'action.decision',
  'action.press',
  'task.awaiting_approval',
  'task.stage_action',
];

/** Напоминания о сроке задачи, которые гасятся при переносе срока в будущее или снятии срока (#2021). */
const TASK_DEADLINE_OBSOLETE_KINDS: readonly NotificationKind[] = [
  'action.deadline',
  'task.deadline_soon',
];

/** Определяет, какие старые уведомления задачи нужно автоматически погасить по доменному событию (#2021). */
function obsoleteTaskKindsFor(
  eventType: string,
  payload: Record<string, unknown>,
): readonly NotificationKind[] {
  if (eventType === TASK_EVENTS.STAGE_CHANGED && payload.cause !== 'workflow_migration') {
    const from = typeof payload.fromState === 'string' ? payload.fromState : '';
    const to = typeof payload.toState === 'string' ? payload.toState : '';
    if (isFinalState(to) && !isFinalState(from)) {
      return TASK_CLOSE_OBSOLETE_KINDS;
    }
  }
  if (eventType === TASK_EVENTS.UPDATED && payload.deadlineChanged === true) {
    const deadline = typeof payload.deadline === 'string' ? payload.deadline : null;
    if (deadline === null) return TASK_DEADLINE_OBSOLETE_KINDS;
    const deadlineMs = Date.parse(deadline);
    if (Number.isFinite(deadlineMs) && deadlineMs > Date.now()) {
      return TASK_DEADLINE_OBSOLETE_KINDS;
    }
  }
  return [];
}

/**
 * Уведомления о задачах (#37): назначение, выполнение, возврат, просрочка.
 * Журнал + notification.dispatch_requested в одной транзакции (канон
 * message-sent.handler); дедуп повторной доставки — (event_id, user_id).
 * Один класс на тип события (диспетчер регистрирует по static eventType).
 */
@Injectable()
class TaskNotificationWriter {
  constructor(
    private readonly repo: NotificationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly featureFlags: FeatureFlagService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly repeats?: UrgentRepeatQueue,
  ) {}

  async write(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const taskId = event.payload.taskId;
    if (typeof taskId !== 'string') return;
    // Определяем устаревшие напоминания задачи для автогашения (#2021).
    const obsoleteKinds = obsoleteTaskKindsFor(event.type, event.payload);
    let notices = taskNotices(event.type, event.payload, event.actorId);
    // Отфильтрованная `payload.audience` не включает выбывших участников закрытого
    // проекта — пересекаем уведомления с `audience` для всех событий задач (W3-04).
    const filterByAudience =
      event.type === TASK_EVENTS.DELETED ||
      event.type === TASK_EVENTS.UPDATED ||
      event.type === TASK_EVENTS.ASSIGNED ||
      event.type === TASK_EVENTS.PARTICIPANTS_CHANGED ||
      event.type === TASK_EVENTS.CREATED ||
      event.type === TASK_EVENTS.PRESS_REQUESTED ||
      event.type === TASK_EVENTS.PRESS_RETURNED ||
      event.type === TASK_EVENTS.PRESS_BLOCKED ||
      event.type === TASK_EVENTS.STAGE_CHANGED;
    if (Array.isArray(event.payload.audience) && filterByAudience) {
      const toIds = (v: unknown): string[] =>
        Array.isArray(v) ? v.filter((id): id is string => typeof id === 'string') : [];
      const extra =
        event.type === TASK_EVENTS.CREATED || event.type === TASK_EVENTS.STAGE_CHANGED
          ? [...toIds(event.payload.deciderIds), ...toIds(event.payload.roleActionUserIds)]
          : [];
      const allowed = new Set([...toIds(event.payload.audience), ...extra]);
      notices = notices.filter((n) => allowed.has(n.userId));
    }
    if (notices.length === 0) {
      if (
        obsoleteKinds.length > 0 &&
        typeof this.notifications.markReadBySourceKinds === 'function'
      ) {
        await this.notifications.markReadBySourceKinds('task', taskId, obsoleteKinds);
      }
      return;
    }
    const masked = await resolveBatchMasked(this.notifications, {
      sourceType: 'task',
      sourceId: taskId,
    });
    const urgentIds = await this.txRunner.run(async (tx) => {
      // Гасим устаревшие напоминания в одной транзакции с записью итоговых уведомлений (#2021).
      if (
        obsoleteKinds.length > 0 &&
        typeof this.notifications.markReadBySourceKinds === 'function'
      ) {
        await this.notifications.markReadBySourceKinds('task', taskId, obsoleteKinds, tx);
      }
      const created = await this.repo.createFromEvent(
        notices.map((n) => ({
          id: randomUUID(),
          user_id: n.userId,
          priority: KIND_PRIORITY[n.kind],
          kind: n.kind,
          source_type: 'task',
          source_id: taskId,
          source_seq: 0n,
          actor_id: event.actorId,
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
      return dispatchCreatedNotifications({
        tx,
        created,
        service: this.notifications,
        repo: this.repo,
        eventBus: this.eventBus,
        actorId: event.actorId,
        actorName: null,
        sourceType: 'task',
        masked,
        aggregateId: taskId,
      });
    });
    for (const notificationId of urgentIds) {
      await this.repeats?.enqueue(notificationId);
    }
  }
}

export { TaskNotificationWriter };

const handlerFor = (eventType: string) => {
  @Injectable()
  class Handler {
    static readonly eventType = eventType;
    constructor(readonly writer: TaskNotificationWriter) {}
    handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
      return this.writer.write(event);
    }
  }
  return Handler;
};

@Injectable()
export class TaskCreatedNotifyHandler extends handlerFor(TASK_EVENTS.CREATED) {}
@Injectable()
export class TaskUpdatedNotifyHandler extends handlerFor(TASK_EVENTS.UPDATED) {}
@Injectable()
export class TaskAssignedNotifyHandler extends handlerFor(TASK_EVENTS.ASSIGNED) {}
@Injectable()
export class TaskParticipantsNotifyHandler extends handlerFor(TASK_EVENTS.PARTICIPANTS_CHANGED) {}
@Injectable()
export class TaskStageNotifyHandler extends handlerFor(TASK_EVENTS.STAGE_CHANGED) {}
@Injectable()
export class TaskOverdueNotifyHandler extends handlerFor(TASK_EVENTS.OVERDUE) {}
@Injectable()
export class TaskDeadlineSoonNotifyHandler extends handlerFor(TASK_EVENTS.DEADLINE_SOON) {}
@Injectable()
export class TaskPressRequestedNotifyHandler extends handlerFor(TASK_EVENTS.PRESS_REQUESTED) {}
@Injectable()
export class TaskPressReturnedNotifyHandler extends handlerFor(TASK_EVENTS.PRESS_RETURNED) {}
export class TaskPressBlockedNotifyHandler extends handlerFor(TASK_EVENTS.PRESS_BLOCKED) {}

/**
 * Удаление задачи (#1545): «Задача удалена» ответственному и соисполнителям.
 * ВАЖНО: в провайдерах модуля регистрируется ПОСЛЕ `TaskDeletedNotifyHandler`
 * (purge старых строк источника) — диспетчер зовёт хендлеры в порядке
 * провайдеров, иначе purge снёс бы только что созданные уведомления.
 */
@Injectable()
export class TaskDeletedRecordNotifyHandler extends handlerFor(TASK_EVENTS.DELETED) {}
