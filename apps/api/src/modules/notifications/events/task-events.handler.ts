import { randomUUID } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import { TASK_EVENTS, type DomainEvent } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { KIND_PRIORITY } from '../priority-resolver.js';
import { NotificationsRepository } from '../notifications.repository.js';
import { NotificationsService } from '../notifications.service.js';
import { taskNotices } from '../task-notifications.js';
import { UrgentRepeatQueue } from '../urgent-repeat.queue.js';
import { dispatchCreatedNotifications, resolveBatchMasked } from './dispatch-batch.helper.js';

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
    let notices = taskNotices(event.type, event.payload, event.actorId);
    // При закрытии, удалении, правке, создании в закрытой стадии или сборе отметок
    // отфильтрованная `payload.audience` не включает внешних участников закрытого
    // проекта — не доставляем им уведомления в журнал и Web Push (#1794).
    const filterByAudience =
      event.type === TASK_EVENTS.DELETED ||
      event.type === TASK_EVENTS.UPDATED ||
      event.type === TASK_EVENTS.ASSIGNED ||
      event.type === TASK_EVENTS.PARTICIPANTS_CHANGED ||
      event.type === TASK_EVENTS.CREATED ||
      event.type === TASK_EVENTS.PRESS_REQUESTED ||
      event.type === TASK_EVENTS.PRESS_RETURNED ||
      event.type === TASK_EVENTS.PRESS_BLOCKED ||
      (event.type === TASK_EVENTS.STAGE_CHANGED && event.payload.toState === 'closed');
    if (Array.isArray(event.payload.audience) && filterByAudience) {
      const toIds = (v: unknown): string[] =>
        Array.isArray(v) ? v.filter((id): id is string => typeof id === 'string') : [];
      const extra =
        event.type === TASK_EVENTS.CREATED
          ? [...toIds(event.payload.deciderIds), ...toIds(event.payload.roleActionUserIds)]
          : [];
      const allowed = new Set([...toIds(event.payload.audience), ...extra]);
      notices = notices.filter((n) => allowed.has(n.userId));
    }
    if (notices.length === 0) return;
    const masked = await resolveBatchMasked(this.notifications, {
      sourceType: 'task',
      sourceId: taskId,
    });
    const urgentIds = await this.txRunner.run(async (tx) => {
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
