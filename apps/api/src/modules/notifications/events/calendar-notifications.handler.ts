import { randomUUID } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import {
  CALENDAR_EVENTS,
  calendarNotificationPayloadSchema,
  type CalendarNotificationPayload,
  type DomainEvent,
  type NotificationKind,
} from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { NotificationsRepository } from '../notifications.repository.js';
import { NotificationsService } from '../notifications.service.js';
import { KIND_PRIORITY } from '../priority-resolver.js';
import { dispatchCreatedNotifications } from './dispatch-batch.helper.js';

/** Максимальная длина текста превью уведомления о встрече. */
const PREVIEW_MAX = 200;

/** Соответствие доменного события календаря и вида уведомления в журнале. */
const EVENT_TO_KIND: Record<string, NotificationKind> = {
  [CALENDAR_EVENTS.INVITED]: 'calendar.invited',
  [CALENDAR_EVENTS.EVENT_UPDATED]: 'calendar.event_updated',
  [CALENDAR_EVENTS.EVENT_CANCELLED]: 'calendar.event_cancelled',
  [CALENDAR_EVENTS.RSVP_CHANGED]: 'calendar.rsvp_changed',
  [CALENDAR_EVENTS.REMINDER_TRIGGERED]: 'calendar.reminder',
  [CALENDAR_EVENTS.RESOURCE_DETACHED]: 'calendar.resource_detached',
};

/** Форматирует краткое превью события календаря для журнала и веб-тоста. */
function buildCalendarPreview(eventType: string, payload: CalendarNotificationPayload): string {
  const title = payload.title?.trim() || 'Встреча';
  if (eventType === CALENDAR_EVENTS.INVITED) {
    return `Приглашение на встречу: ${title}`.slice(0, PREVIEW_MAX);
  }
  if (eventType === CALENDAR_EVENTS.EVENT_UPDATED) {
    return `Встреча изменена: ${title}`.slice(0, PREVIEW_MAX);
  }
  if (eventType === CALENDAR_EVENTS.EVENT_CANCELLED) {
    const reason = payload.reason?.trim() ? ` · ${payload.reason.trim()}` : '';
    return `Встреча отменена: ${title}${reason}`.slice(0, PREVIEW_MAX);
  }
  if (eventType === CALENDAR_EVENTS.RSVP_CHANGED) {
    const label =
      payload.rsvpStatus === 'accepted'
        ? 'Придёт'
        : payload.rsvpStatus === 'tentative'
          ? 'Возможно'
          : 'Не сможет';
    const reason = payload.reason?.trim() ? ` · ${payload.reason.trim()}` : '';
    return `${label}: ${title}${reason}`.slice(0, PREVIEW_MAX);
  }
  if (eventType === CALENDAR_EVENTS.REMINDER_TRIGGERED) {
    return `Скоро начнётся: ${title}`.slice(0, PREVIEW_MAX);
  }
  if (eventType === CALENDAR_EVENTS.RESOURCE_DETACHED) {
    const res = payload.resourceName ? ` (${payload.resourceName})` : '';
    return `Ресурс освобождён${res}: ${title}`.slice(0, PREVIEW_MAX);
  }
  return title.slice(0, PREVIEW_MAX);
}

/**
 * Обработчик доменных событий встреч календаря (#471 Р7):
 * переводит `calendar.invited`, `event_updated`, `event_cancelled`, `rsvp_changed`,
 * `reminder_triggered`, `resource_detached` в журнал `notifications` (`sourceType: 'calendar_event'`)
 * и доставляет их через `dispatchCreatedNotifications` (Web Push маскирует `WebPushPrivacyService`).
 */
@Injectable()
export class CalendarNotificationsHandler {
  static readonly eventTypes = [
    CALENDAR_EVENTS.INVITED,
    CALENDAR_EVENTS.EVENT_UPDATED,
    CALENDAR_EVENTS.EVENT_CANCELLED,
    CALENDAR_EVENTS.RSVP_CHANGED,
    CALENDAR_EVENTS.REMINDER_TRIGGERED,
    CALENDAR_EVENTS.RESOURCE_DETACHED,
  ] as const;

  constructor(
    private readonly repo: NotificationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly featureFlags: FeatureFlagService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly logger?: PinoLogger,
  ) {
    this.logger?.setContext(CalendarNotificationsHandler.name);
  }

  /** Создаёт записи уведомлений и отправляет их в outbox-диспетчер. */
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const kind = EVENT_TO_KIND[event.type];
    if (!kind) return;

    const parsed = calendarNotificationPayloadSchema.safeParse(event.payload);
    if (!parsed.success) {
      this.logger?.warn(
        { eventId: event.id, type: event.type, err: parsed.error },
        'notifications: некорректный payload события calendar.* — уведомления не пишем',
      );
      return;
    }

    const payload = parsed.data;
    const actorId = payload.actorId ?? event.actorId ?? null;
    // Для reminder_triggered actorId отсутствует — доставляем всем из recipientIds.
    const recipients = [...new Set(payload.recipientIds)].filter(
      (uid) => uid && (event.type === CALENDAR_EVENTS.REMINDER_TRIGGERED || uid !== actorId),
    );
    if (recipients.length === 0) return;

    const preview = buildCalendarPreview(event.type, payload);
    const priority = KIND_PRIORITY[kind];

    await this.txRunner.run(async (tx) => {
      const created = await this.repo.createFromEvent(
        recipients.map((userId) => ({
          id: randomUUID(),
          user_id: userId,
          priority,
          kind,
          source_type: 'calendar_event',
          source_id: payload.eventId,
          source_seq: 0n,
          actor_id: actorId,
          preview,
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
        sourceType: 'calendar_event',
        aggregateId: payload.eventId,
      });
    });
  }
}
