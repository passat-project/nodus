import { Injectable } from '@nestjs/common';
import {
  ABSENCE_EVENTS,
  CALENDAR_EVENTS,
  CHAT_EVENTS,
  CORRESPONDENCE_EVENTS,
  DIRECTORY_EVENTS,
  FILE_EVENTS,
  KB_EVENTS,
  PROJECT_EVENTS,
  REGISTRY_EVENTS,
  REPORT_EVENTS,
  RESOURCE_EVENTS,
  TASK_EVENTS,
  WORKFLOW_EVENTS,
  type DomainEventHandler,
} from '@nodus/contracts';

import { DashboardQueryEngineService } from '../../../core/dashboard/dashboard-query-engine.service.js';

/**
 * Подписчик событий изменения прав, состава проектов, отсутствий, чатов, БЗ, файлов и отчётов
 * (#1431, #1466): мгновенно сбрасывает 10-секундный кэш BI-виджетов (`DashboardQueryEngineService`).
 * `HomeModule` импортируется последним в `AppModule`, чтобы сброс кэша виджетов всегда
 * выполнялся ПОСЛЕ доменных сбросов кэшей прав и синхронизации контекстов.
 */
@Injectable()
export class HomeWidgetCacheInvalidatorHandler implements DomainEventHandler {
  static readonly eventTypes = [
    PROJECT_EVENTS.CREATED,
    PROJECT_EVENTS.UPDATED,
    PROJECT_EVENTS.PARTICIPANTS_CHANGED,
    PROJECT_EVENTS.ROSTER_SYNCED,
    DIRECTORY_EVENTS.USER_UPDATED,
    DIRECTORY_EVENTS.USER_DEACTIVATED,
    DIRECTORY_EVENTS.USER_ACTIVATED,
    DIRECTORY_EVENTS.USER_DELETED,
    DIRECTORY_EVENTS.DEPARTMENT_UPDATED,
    DIRECTORY_EVENTS.DEPARTMENT_DELETED,
    DIRECTORY_EVENTS.ROLE_DELETED,
    DIRECTORY_EVENTS.ROLE_PERMISSIONS_CHANGED,
    DIRECTORY_EVENTS.ROLE_MEMBERS_CHANGED,
    DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
    ABSENCE_EVENTS.CREATED,
    ABSENCE_EVENTS.UPDATED,
    ABSENCE_EVENTS.DELETED,
    REPORT_EVENTS.UPDATED,
    REPORT_EVENTS.DELETED,
    REPORT_EVENTS.ACCESS_CHANGED,
    KB_EVENTS.SPACE_UPDATED,
    KB_EVENTS.SPACE_ACCESS_CHANGED,
    KB_EVENTS.SPACE_ARCHIVED,
    KB_EVENTS.SPACE_RESTORED,
    CHAT_EVENTS.CONVERSATION_UPDATED,
    CHAT_EVENTS.CONVERSATION_DELETED,
    CHAT_EVENTS.MESSAGE_DELETED,
    FILE_EVENTS.TRASHED,
    FILE_EVENTS.PURGED,
    REGISTRY_EVENTS.UPDATED,
    REGISTRY_EVENTS.ARCHIVED,
    TASK_EVENTS.UPDATED,
    TASK_EVENTS.PARTICIPANTS_CHANGED,
    TASK_EVENTS.ASSIGNED,
    TASK_EVENTS.TYPE_CHANGED,
    TASK_EVENTS.DELETED,
    CORRESPONDENCE_EVENTS.LETTER_UPDATED,
    CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
    CORRESPONDENCE_EVENTS.LETTER_DELETED,
    WORKFLOW_EVENTS.TYPE_UPDATED,
    WORKFLOW_EVENTS.TYPE_ARCHIVED,
    WORKFLOW_EVENTS.PUBLISHED,
    CALENDAR_EVENTS.EVENT_CHANGED,
    RESOURCE_EVENTS.BOOKING_CREATED,
    RESOURCE_EVENTS.BOOKING_UPDATED,
    RESOURCE_EVENTS.BOOKING_STATUS_CHANGED,
    RESOURCE_EVENTS.BOOKING_CANCELLED,
  ] as const;

  constructor(private readonly engine: DashboardQueryEngineService) {}

  async handle(event?: { type?: string }): Promise<void> {
    const type = event?.type;
    if (type && (type.startsWith('calendar.') || type.startsWith('resource.'))) {
      this.engine.invalidateWidgetCache('calendar');
      return;
    }
    if (type && type.startsWith('chat.')) {
      this.engine.invalidateWidgetCache('chat');
      return;
    }
    if (type && type.startsWith('kb.')) {
      this.engine.invalidateWidgetCache('kb');
      return;
    }
    if (type && type.startsWith('file.')) {
      this.engine.invalidateWidgetCache('files');
      return;
    }
    this.engine.invalidateWidgetCache();
  }
}
