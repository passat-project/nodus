import { describe, expect, it, vi } from 'vitest';
import { CORRESPONDENCE_EVENTS, DIRECTORY_EVENTS } from '@nodus/contracts';

import {
  LetterAccessLostWriter,
  LetterParticipantsAccessLostHandler,
  LetterRoleAccessLostHandler,
  LetterStageChangedAccessLostHandler,
  LetterUpdatedAccessLostHandler,
} from './letter-access-lost.handler.js';

function makeEvent<T>(type: string, payload: T) {
  return { id: 'evt-1', type, payload, actorId: 'actor-1', occurredAt: new Date() } as never;
}

describe('LetterAccessLostHandler (W14-03)', () => {
  it('очищает уведомления письма при включении confidential (булевом и строковом to="true") пакетно', async () => {
    const service = {
      purgeBySourceForUsers: vi.fn().mockResolvedValue(1),
      purgeByUserSources: vi.fn().mockResolvedValue(true),
    };
    const accessRepo = {
      findUserIdsBySource: vi.fn().mockResolvedValue(['u-allowed', 'u-lost']),
      findSourceIdsByUsers: vi.fn(),
    };
    const featureFlags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const letterVisibility = {
      visibleLetterIds: vi.fn(),
      visibleViewerIdsForLetter: vi.fn(async () => new Set(['u-allowed'])),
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

    // Строковое `to: 'true'` без корневого `confidential` также запускает полную проверку
    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: 'letter-1',
        changes: [{ field: 'confidential', from: 'false', to: 'true' }],
      }),
    );

    expect(accessRepo.findUserIdsBySource).toHaveBeenCalledWith('letter', 'letter-1');
    expect(letterVisibility.visibleViewerIdsForLetter).toHaveBeenCalledTimes(1);
    expect(service.purgeBySourceForUsers).toHaveBeenCalledWith('letter', 'letter-1', ['u-lost']);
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
        letterId: 'letter-unconf',
        confidential: false,
        changes: [
          { field: 'confidential', from: 'true', to: 'false' },
          { field: 'addresseeId', from: 'u-old-addr', to: 'u-new-addr' },
        ],
      }),
    );

    expect(roleMembership.effectivePermissions).toHaveBeenCalledTimes(1);
    expect(roleMembership.effectivePermissions).toHaveBeenCalledWith('u-old-addr', undefined, {
      fresh: true,
    });
    expect(service.purgeBySourceForUsers).toHaveBeenCalledWith('letter', 'letter-unconf', [
      'u-old-addr',
    ]);
  });

  it('очищает уведомления при возврате исходящего письма в черновик (LETTER_STAGE_CHANGED → backlog)', async () => {
    const service = { purgeBySourceForUsers: vi.fn().mockResolvedValue(1) };
    const accessRepo = {
      findUserIdsBySource: vi.fn().mockResolvedValue(['u-author', 'u-registrar']),
      findSourceIdsByUsers: vi.fn(),
    };
    const featureFlags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const letterVisibility = {
      visibleLetterIds: vi.fn(),
      visibleViewerIdsForLetter: vi.fn(async () => new Set(['u-author'])),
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
        letterId: 'letter-draft',
        fromState: 'active',
        toState: 'backlog',
      }),
    );

    expect(service.purgeBySourceForUsers).toHaveBeenCalledWith('letter', 'letter-draft', [
      'u-registrar',
    ]);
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
        letterId: 'letter-2',
        added: [],
        removed: ['u-removed'],
        role: 'observer',
      }),
    );

    expect(service.purgeBySourceForUsers).toHaveBeenCalledWith('letter', 'letter-2', ['u-removed']);
  });

  it('при ROLE_ACCESS_CHANGED пакетно чистит все потерянные письма пользователя через purgeByUserSources', async () => {
    const service = {
      purgeBySourceForUsers: vi.fn(),
      purgeByUserSources: vi.fn().mockResolvedValue(true),
    };
    const accessRepo = {
      findUserIdsBySource: vi.fn(),
      findSourceIdsByUsers: vi.fn().mockResolvedValue([
        { userId: 'u-demoted', sourceId: 'letter-keep' },
        { userId: 'u-demoted', sourceId: 'letter-drop-1' },
        { userId: 'u-demoted', sourceId: 'letter-drop-2' },
      ]),
    };
    const featureFlags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const letterVisibility = {
      visibleLetterIds: vi.fn(async () => new Set(['letter-keep'])),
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
        userIds: ['u-demoted'],
      }),
    );

    expect(roleMembership.effectivePermissions).toHaveBeenCalledWith('u-demoted', undefined, {
      fresh: true,
    });
    expect(service.purgeByUserSources).toHaveBeenCalledTimes(1);
    expect(service.purgeByUserSources).toHaveBeenCalledWith('letter', 'u-demoted', [
      'letter-drop-1',
      'letter-drop-2',
    ]);
  });
});
