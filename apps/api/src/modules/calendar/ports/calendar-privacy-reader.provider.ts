import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { CalendarPrivacyReader } from './calendar-privacy-reader.port.js';

/**
 * Реализация `CALENDAR_PRIVACY_READER` (#471 Р7): проверяет видимость встречи
 * (и любых её исключений) для маскировки текста на экране блокировки Web Push.
 */
@Injectable()
export class CalendarPrivacyReaderProvider implements CalendarPrivacyReader {
  constructor(
    private readonly prisma: PrismaService,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  async isPrivateEvent(eventId: string): Promise<boolean> {
    if (!(await this.featureFlags.isEnabled('calendar'))) return true;
    const event = await this.prisma.calendarEvent.findUnique({
      where: { id: eventId },
      select: {
        visibility: true,
        exceptions: {
          where: { overrideVisibility: 'private' },
          select: { id: true },
          take: 1,
        },
      },
    });
    if (!event) return true;
    return event.visibility === 'private' || event.exceptions.length > 0;
  }

  /**
   * Проверяет, привязана ли беседа к приватной встрече (fail-closed даже при выключенном флаге
   * `calendar`: ранее созданный групповой чат остаётся живым в `chat`, ADR-0064).
   */
  async isPrivateConversation(conversationId: string): Promise<boolean> {
    const row = await this.prisma.calendarEvent.findFirst({
      where: {
        conversationId,
        OR: [
          { visibility: 'private' },
          { exceptions: { some: { overrideVisibility: 'private' } } },
        ],
      },
      select: { id: true },
    });
    return Boolean(row);
  }
}
