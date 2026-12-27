import { Injectable, Optional } from '@nestjs/common';
import {
  CALENDAR_EVENTS,
  calendarAccessRevokedPayloadSchema,
  type CalendarAccessRevokedPayload,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { NotificationsAccessRepository } from '../notifications-access.repository.js';
import { NotificationsService } from '../notifications.service.js';

/**
 * Очистка уведомлений `source_type = 'calendar_event'` при потере доступа к встрече (#1918):
 * при исключении участника, снятии статуса общекорпоративного события или переводе
 * встречи в приватный режим удаляет прежние записи уведомлений (вместе с названием
 * встречи) у потерявших доступ пользователей и рассылает `notification.read` по WS.
 */
@Injectable()
export class CalendarAccessLostHandler implements DomainEventHandler<CalendarAccessRevokedPayload> {
  static readonly eventType = CALENDAR_EVENTS.ACCESS_REVOKED;

  constructor(
    private readonly service: NotificationsService,
    private readonly accessRepo: NotificationsAccessRepository,
    private readonly featureFlags: FeatureFlagService,
    @Optional() private readonly logger?: PinoLogger,
  ) {
    this.logger?.setContext(CalendarAccessLostHandler.name);
  }

  /** Удаляет уведомления встречи у исключённых пользователей и всех вне `retainUserIds`. */
  async handle(event: DomainEvent<CalendarAccessRevokedPayload>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;

    const parsed = calendarAccessRevokedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) {
      this.logger?.warn(
        { eventId: event.id, err: parsed.error },
        'notifications: некорректный payload calendar.access_revoked — очистка пропущена',
      );
      return;
    }

    const { eventId, removedUserIds, retainUserIds } = parsed.data;
    const toPurge = new Set<string>(removedUserIds);

    if (retainUserIds !== undefined) {
      const retained = new Set(retainUserIds);
      const holders = await this.accessRepo.findUserIdsBySource('calendar_event', eventId);
      for (const userId of holders) {
        if (!retained.has(userId)) toPurge.add(userId);
      }
    }

    if (toPurge.size === 0) return;
    await this.service.purgeBySourceForUsers('calendar_event', eventId, [...toPurge]);
  }
}
