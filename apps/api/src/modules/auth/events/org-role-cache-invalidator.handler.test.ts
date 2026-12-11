import { describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS } from '@nodus/contracts';

import { getOrLoadOrgRoleCache } from '../../../core/ports/org-role-cache.js';
import { OrgRoleCacheInvalidatorHandler } from './org-role-cache-invalidator.handler.js';

describe('OrgRoleCacheInvalidatorHandler (#1431)', () => {
  it('сбрасывает кэш оргструктуры и ролей при событиях directory.*', async () => {
    const prisma = {};
    const loader = vi.fn(async () => ['role-1']);
    await getOrLoadOrgRoleCache(prisma, 'role:ids:u1', loader);
    expect(loader).toHaveBeenCalledTimes(1);

    const handler = new OrgRoleCacheInvalidatorHandler();
    await handler.handle();

    await getOrLoadOrgRoleCache(prisma, 'role:ids:u1', loader);
    expect(loader).toHaveBeenCalledTimes(2);
    expect(OrgRoleCacheInvalidatorHandler.eventTypes).toContain(
      DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
    );
  });
});
