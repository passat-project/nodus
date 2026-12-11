import { Injectable } from '@nestjs/common';
import {
  ABSENCE_EVENTS,
  DIRECTORY_EVENTS,
  PROJECT_EVENTS,
  type DomainEventHandler,
} from '@nodus/contracts';

import { HomeDashboardService } from '../home-dashboard.service.js';

/**
 * Подписчик событий изменения прав, состава проектов и отсутствий (#1431):
 * мгновенно сбрасывает 10-секундный кэш BI-виджетов Главной (`HomeDashboardService`),
 * чтобы после исключения из секретного проекта или снятия прав руководителя
 * агрегаты не удерживались до истечения TTL.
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
  ] as const;

  constructor(private readonly dashboard: HomeDashboardService) {}

  async handle(): Promise<void> {
    this.dashboard.invalidateWidgetCache();
  }
}
