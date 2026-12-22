import { describe, expect, it, vi } from 'vitest';
import { CORRESPONDENCE_EVENTS } from '@nodus/contracts';

import {
  filterLetterRosterActive,
  joinLetterAsObserverTx,
  resolveNonPublicLetterIds,
} from './letter-chat-feed.helper.js';

/** Модульные тесты хелперов `letter-chat-feed.helper.ts` (#1711). */
describe('letter-chat-feed.helper (#1711)', () => {
  it('filterLetterRosterActive отфильтровывает неактивных и выставляет ownerActive', async () => {
    const userProfiles = {
      filterActiveUserIds: vi.fn(async () => ['u-active']),
    };
    const res = await filterLetterRosterActive(
      {
        ownerId: 'u-fired',
        members: [
          { userId: 'u-active', muted: false },
          { userId: 'u-gone', muted: true },
        ],
      },
      userProfiles,
    );
    expect(res).toEqual({
      ownerId: 'u-fired',
      ownerActive: false,
      members: [{ userId: 'u-active', muted: false }],
    });
  });

  it('resolveNonPublicLetterIds отсекает незарегистрированные, конфиденциальные и удалённые письма', async () => {
    const denied = await resolveNonPublicLetterIds(
      ['l-ok', 'l-draft', 'l-conf', 'l-del', 'l-sec'],
      async () => new Set(['l-sec']),
      async () =>
        new Map([
          ['l-ok', { confidential: false, deletedAt: null, registeredAt: new Date() }],
          ['l-draft', { confidential: false, deletedAt: null, registeredAt: null }],
          ['l-conf', { confidential: true, deletedAt: null, registeredAt: new Date() }],
          ['l-del', { confidential: false, deletedAt: new Date(), registeredAt: new Date() }],
          ['l-sec', { confidential: false, deletedAt: null, registeredAt: new Date() }],
        ]),
    );
    expect(denied.has('l-ok')).toBe(false);
    expect(denied.has('l-draft')).toBe(true);
    expect(denied.has('l-conf')).toBe(true);
    expect(denied.has('l-del')).toBe(true);
    expect(denied.has('l-sec')).toBe(true);
    expect(
      await resolveNonPublicLetterIds(
        [],
        async () => new Set(),
        async () => new Map(),
      ),
    ).toEqual(new Set());
  });

  it('joinLetterAsObserverTx добавляет наблюдателя и публикует строгий payload LETTER_PARTICIPANTS_CHANGED', async () => {
    const eventBus = { emit: vi.fn(async () => undefined) };
    const tx = {
      $queryRaw: vi.fn(async () => [
        {
          reg_number: 'Вх-12',
          subject: 'Запрос',
          confidential: false,
          system_state: 'open',
          registered_at: new Date(),
          deleted_at: null,
          addressee_id: 'u-addr',
          executor_id: 'u-exec',
          resolver_id: null,
          created_by: 'u-creator',
        },
      ]),
      letterParticipant: {
        findMany: vi.fn(async () => [{ userId: 'u-p1' }]),
        upsert: vi.fn(async () => undefined),
      },
    };
    const status = await joinLetterAsObserverTx(tx as never, 'l-1', 'u-obs', eventBus as never);
    expect(status).toBe('joined');
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
      {
        letterId: 'l-1',
        regNumber: 'Вх-12',
        subject: 'Запрос',
        role: 'observer',
        added: ['u-obs'],
        removed: [],
        audience: ['u-addr', 'u-exec', 'u-creator', 'u-p1', 'u-obs'],
      },
      { actorId: 'u-obs', aggregateType: 'letter', aggregateId: 'l-1' },
    );
  });
});
