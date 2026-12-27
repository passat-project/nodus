import { describe, expect, it, vi } from 'vitest';
import {
  CALENDAR_EVENTS,
  type CalendarAccessRevokedPayload,
  type DomainEvent,
} from '@nodus/contracts';

import { CalendarAccessLostHandler } from './calendar-access-lost.handler.js';

const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const USER_1 = '22222222-2222-4222-8222-222222222221';
const USER_2 = '22222222-2222-4222-8222-222222222222';
const USER_3 = '22222222-2222-4222-8222-222222222223';

function makeEvent(
  payload: CalendarAccessRevokedPayload,
): DomainEvent<CalendarAccessRevokedPayload> {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    type: CALENDAR_EVENTS.ACCESS_REVOKED,
    createdAt: '2026-12-27T10:00:00.000Z',
    actorId: USER_1,
    aggregateType: 'calendar_event',
    aggregateId: EVENT_ID,
    payload,
  };
}

function setup(options: { enabled?: boolean; holders?: string[] } = {}) {
  const service = { purgeBySourceForUsers: vi.fn().mockResolvedValue(1) };
  const accessRepo = {
    findUserIdsBySource: vi.fn().mockResolvedValue(options.holders ?? []),
  };
  const featureFlags = { isEnabled: vi.fn().mockResolvedValue(options.enabled ?? true) };
  const logger = { setContext: vi.fn(), warn: vi.fn() };
  const handler = new CalendarAccessLostHandler(
    service as never,
    accessRepo as never,
    featureFlags as never,
    logger as never,
  );
  return { handler, service, accessRepo, featureFlags, logger };
}

describe('CalendarAccessLostHandler (#1918)', () => {
  it('удаляет уведомления исключённых участников встречи по sourceType calendar_event', async () => {
    const { handler, service, accessRepo } = setup();
    await handler.handle(makeEvent({ eventId: EVENT_ID, removedUserIds: [USER_2] }));

    expect(accessRepo.findUserIdsBySource).not.toHaveBeenCalled();
    expect(service.purgeBySourceForUsers).toHaveBeenCalledWith('calendar_event', EVENT_ID, [
      USER_2,
    ]);
  });

  it('при сужении видимости (retainUserIds) чистит всех держателей уведомлений вне списка оставшихся', async () => {
    const { handler, service, accessRepo } = setup({ holders: [USER_1, USER_2, USER_3] });
    await handler.handle(
      makeEvent({
        eventId: EVENT_ID,
        removedUserIds: [],
        retainUserIds: [USER_1],
      }),
    );

    expect(accessRepo.findUserIdsBySource).toHaveBeenCalledWith('calendar_event', EVENT_ID);
    expect(service.purgeBySourceForUsers).toHaveBeenCalledWith('calendar_event', EVENT_ID, [
      USER_2,
      USER_3,
    ]);
  });

  it('ничего не удаляет при выключенном фичефлаге notifications', async () => {
    const { handler, service } = setup({ enabled: false });
    await handler.handle(makeEvent({ eventId: EVENT_ID, removedUserIds: [USER_2] }));
    expect(service.purgeBySourceForUsers).not.toHaveBeenCalled();
  });

  it('игнорирует невалидный payload с предупреждением в лог', async () => {
    const { handler, service, logger } = setup();
    await handler.handle(makeEvent({ eventId: 'not-a-uuid', removedUserIds: [] } as never));
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(service.purgeBySourceForUsers).not.toHaveBeenCalled();
  });
});
