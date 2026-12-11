import { Injectable } from '@nestjs/common';
import { DIRECTORY_EVENTS, type DomainEventHandler } from '@nodus/contracts';

import { invalidateAllOrgRoleCaches } from '../../../core/ports/org-role-cache.js';

/**
 * Подписчик событий оргструктуры и ролей (#1431): мгновенно сбрасывает
 * 30-секундный in-process кэш `OrgStructureProvider` / `RoleMembershipProvider`
 * при любых изменениях подразделений, должностных связей, статусов и прав,
 * чтобы права и иерархия не отставали до истечения TTL.
 */
@Injectable()
export class OrgRoleCacheInvalidatorHandler implements DomainEventHandler {
  static readonly eventTypes = [
    DIRECTORY_EVENTS.USER_CREATED,
    DIRECTORY_EVENTS.USER_UPDATED,
    DIRECTORY_EVENTS.USER_DEACTIVATED,
    DIRECTORY_EVENTS.USER_ACTIVATED,
    DIRECTORY_EVENTS.USER_DELETED,
    DIRECTORY_EVENTS.INVITATION_ACCEPTED,
    DIRECTORY_EVENTS.DEPARTMENT_CREATED,
    DIRECTORY_EVENTS.DEPARTMENT_UPDATED,
    DIRECTORY_EVENTS.DEPARTMENT_DELETED,
    DIRECTORY_EVENTS.ROLE_DELETED,
    DIRECTORY_EVENTS.ROLE_PERMISSIONS_CHANGED,
    DIRECTORY_EVENTS.ROLE_MEMBERS_CHANGED,
    DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
  ] as const;

  async handle(): Promise<void> {
    invalidateAllOrgRoleCaches();
  }
}
