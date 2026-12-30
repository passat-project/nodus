import { describe, expect, it, vi } from 'vitest';
import { CORRESPONDENCE_EVENTS, DIRECTORY_EVENTS } from '@nodus/contracts';

import {
  LetterAccessLostWriter,
  LetterParticipantsAccessLostHandler,
  LetterRoleAccessLostHandler,
  LetterStageChangedAccessLostHandler,
  LetterUpdatedAccessLostHandler,
} from './letter-access-lost.handler.js';

const LETTER_1 = '11111111-1111-4111-8111-111111111111';
const LETTER_2 = '22222222-2222-4222-8222-222222222222';
const LETTER_KEEP = '33333333-3333-4333-8333-333333333333';
const LETTER_DROP_1 = '44444444-4444-4444-8444-444444444444';
const LETTER_DROP_2 = '55555555-5555-4555-8555-555555555555';
const U_ALLOWED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const U_LOST = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const U_OLD_ADDR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const U_NEW_ADDR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4';
const U_REMOVED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5';
const U_DEMOTED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6';

function makeEvent<T>(type: string, payload: T) {
  return { id: 'evt-1', type, payload, actorId: U_ALLOWED, occurredAt: new Date() } as never;
}

describe('LetterAccessLostHandler (W14-03, #2039)', () => {
  it('очищает уведомления письма при включении confidential (булевом и строковом to="true") пакетно', async () => {
    const service = {
      purgeBySourceForUsers: vi.fn().mockResolvedValue(1),
      purgeByUserSources: vi.fn().mockResolvedValue(true),
    };
    const accessRepo = {
      findUserIdsBySource: vi.fn().mockResolvedValue([U_ALLOWED, U_LOST]),
      findSourceIdsByUsers: vi.fn(),
    };
    const featureFlags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const letterVisibility = {
      visibleLetterIds: vi.fn(),
      visibleViewerIdsForLetter: vi.fn(async () => new Set([U_ALLOWED])),
    };
    const roleMembership = {
      effectivePermissions: vi.fn().mockResolvedValue(['correspondence.read']),
    };

    const writer = new LetterAccessLostWriter(
      service as never,
      accessRepo as never,
      featureFlags as never,
      letterVisibility as never,
      roleMembership as never,
    );
    const handler = new LetterUpdatedAccessLostHandler(writer);

    // Строковое `to: 'true'` без корневого `confidential` также запускает полную проверку.
    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: LETTER_1,
        changes: [{ field: 'confidential', from: 'false', to: 'true' }],
      }),
    );

    expect(accessRepo.findUserIdsBySource).toHaveBeenCalledWith('letter', LETTER_1);
    expect(letterVisibility.visibleViewerIdsForLetter).toHaveBeenCalledTimes(1);
    expect(service.purgeBySourceForUsers).toHaveBeenCalledWith('letter', LETTER_1, [U_LOST]);
  });

  it('при снятии confidential ("true" → "false") со сменой addresseeId не передаёт "true" как userId', async () => {
    const service = {
      purgeBySourceForUsers: vi.fn().mockResolvedValue(1),
      purgeByUserSources: vi.fn(),
    };
    const accessRepo = { findUserIdsBySource: vi.fn(), findSourceIdsByUsers: vi.fn() };
    const featureFlags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const letterVisibility = {
      visibleLetterIds: vi.fn(async () => new Set<string>()),
    };
    const roleMembership = {
      effectivePermissions: vi.fn().mockResolvedValue([]),
    };

    const writer = new LetterAccessLostWriter(
      service as never,
      accessRepo as never,
      featureFlags as never,
      letterVisibility as never,
      roleMembership as never,
    );
    const handler = new LetterUpdatedAccessLostHandler(writer);

    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: LETTER_1,
        confidential: false,
        changes: [
          { field: 'confidential', from: 'true', to: 'false' },
          { field: 'addresseeId', from: U_OLD_ADDR, to: U_NEW_ADDR },
        ],
      }),
    );

    expect(roleMembership.effectivePermissions).toHaveBeenCalledTimes(1);
    expect(roleMembership.effectivePermissions).toHaveBeenCalledWith(U_OLD_ADDR, undefined, {
      fresh: true,
    });
    expect(service.purgeBySourceForUsers).toHaveBeenCalledWith('letter', LETTER_1, [U_OLD_ADDR]);
  });

  it('игнорирует пустую строку "" и не-UUID в changes.from при первичном назначении адресата (#2039)', async () => {
    const service = { purgeBySourceForUsers: vi.fn(), purgeByUserSources: vi.fn() };
    const accessRepo = { findUserIdsBySource: vi.fn(), findSourceIdsByUsers: vi.fn() };
    const featureFlags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const letterVisibility = { visibleLetterIds: vi.fn() };
    const roleMembership = { effectivePermissions: vi.fn() };

    const writer = new LetterAccessLostWriter(
      service as never,
      accessRepo as never,
      featureFlags as never,
      letterVisibility as never,
      roleMembership as never,
    );
    const handler = new LetterUpdatedAccessLostHandler(writer);

    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: LETTER_1,
        confidential: false,
        changes: [
          { field: 'addresseeId', from: '', to: U_NEW_ADDR },
          { field: 'executorId', from: 'not-a-uuid', to: U_NEW_ADDR },
        ],
      }),
    );

    expect(roleMembership.effectivePermissions).not.toHaveBeenCalled();
    expect(service.purgeBySourceForUsers).not.toHaveBeenCalled();
  });

  it('очищает уведомления при возврате исходящего письма в черновик (LETTER_STAGE_CHANGED → backlog)', async () => {
    const service = { purgeBySourceForUsers: vi.fn().mockResolvedValue(1) };
    const accessRepo = {
      findUserIdsBySource: vi.fn().mockResolvedValue([U_ALLOWED, U_LOST]),
      findSourceIdsByUsers: vi.fn(),
    };
    const featureFlags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const letterVisibility = {
      visibleLetterIds: vi.fn(),
      visibleViewerIdsForLetter: vi.fn(async () => new Set([U_ALLOWED])),
    };
    const roleMembership = { effectivePermissions: vi.fn().mockResolvedValue([]) };

    const writer = new LetterAccessLostWriter(
      service as never,
      accessRepo as never,
      featureFlags as never,
      letterVisibility as never,
      roleMembership as never,
    );
    const handler = new LetterStageChangedAccessLostHandler(writer);

    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED, {
        letterId: LETTER_2,
        fromState: 'active',
        toState: 'backlog',
      }),
    );

    expect(service.purgeBySourceForUsers).toHaveBeenCalledWith('letter', LETTER_2, [U_LOST]);
  });

  it('очищает уведомления снятых участников письма по LETTER_PARTICIPANTS_CHANGED', async () => {
    const service = { purgeBySourceForUsers: vi.fn().mockResolvedValue(1) };
    const accessRepo = { findUserIdsBySource: vi.fn(), findSourceIdsByUsers: vi.fn() };
    const featureFlags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const letterVisibility = {
      visibleLetterIds: vi.fn(async () => new Set<string>()),
    };
    const roleMembership = {
      effectivePermissions: vi.fn().mockResolvedValue([]),
    };

    const writer = new LetterAccessLostWriter(
      service as never,
      accessRepo as never,
      featureFlags as never,
      letterVisibility as never,
      roleMembership as never,
    );
    const handler = new LetterParticipantsAccessLostHandler(writer);

    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED, {
        letterId: LETTER_2,
        added: [],
        removed: [U_REMOVED, '', 'bad-id'],
        role: 'observer',
      }),
    );

    expect(service.purgeBySourceForUsers).toHaveBeenCalledWith('letter', LETTER_2, [U_REMOVED]);
  });

  it('при ROLE_ACCESS_CHANGED пакетно чистит все потерянные письма пользователя через purgeByUserSources', async () => {
    const service = {
      purgeBySourceForUsers: vi.fn(),
      purgeByUserSources: vi.fn().mockResolvedValue(true),
    };
    const accessRepo = {
      findUserIdsBySource: vi.fn(),
      findSourceIdsByUsers: vi.fn().mockResolvedValue([
        { userId: U_DEMOTED, sourceId: LETTER_KEEP },
        { userId: U_DEMOTED, sourceId: LETTER_DROP_1 },
        { userId: U_DEMOTED, sourceId: LETTER_DROP_2 },
      ]),
    };
    const featureFlags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const letterVisibility = {
      visibleLetterIds: vi.fn(async () => new Set([LETTER_KEEP])),
    };
    const roleMembership = {
      effectivePermissions: vi.fn().mockResolvedValue([]),
    };

    const writer = new LetterAccessLostWriter(
      service as never,
      accessRepo as never,
      featureFlags as never,
      letterVisibility as never,
      roleMembership as never,
    );
    const handler = new LetterRoleAccessLostHandler(writer);

    await handler.handle(
      makeEvent(DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED, {
        roleId: 'role-1',
        reason: 'permissions',
        userIds: [U_DEMOTED, ''],
      }),
    );

    expect(roleMembership.effectivePermissions).toHaveBeenCalledWith(U_DEMOTED, undefined, {
      fresh: true,
    });
    expect(service.purgeByUserSources).toHaveBeenCalledTimes(1);
    expect(service.purgeByUserSources).toHaveBeenCalledWith('letter', U_DEMOTED, [
      LETTER_DROP_1,
      LETTER_DROP_2,
    ]);
  });
});
