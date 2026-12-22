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

  it('resolveNonPublicLetterIds за один запрос visibilityRows отсекает черновики, конфиденциальные, удалённые и секретные проекты', async () => {
    const letters = {
      visibilityRows: vi.fn(async () => [
        {
          id: 'l-ok',
          confidential: false,
          deletedAt: null,
          registeredAt: new Date(),
          projectId: 'p-open',
        },
        {
          id: 'l-draft',
          confidential: false,
          deletedAt: null,
          registeredAt: null,
          projectId: 'p-open',
        },
        {
          id: 'l-conf',
          confidential: true,
          deletedAt: null,
          registeredAt: new Date(),
          projectId: 'p-open',
        },
        {
          id: 'l-del',
          confidential: false,
          deletedAt: new Date(),
          registeredAt: new Date(),
          projectId: 'p-open',
        },
        {
          id: 'l-sec',
          confidential: false,
          deletedAt: null,
          registeredAt: new Date(),
          projectId: 'p-secret',
        },
      ]),
    };
    const projects = {
      knowledgeStates: vi.fn(
        async () =>
          new Map([
            ['p-open', { status: 'active', visibility: 'open' as const, name: 'Open' }],
            ['p-secret', { status: 'active', visibility: 'secret' as const, name: 'Secret' }],
          ]),
      ),
    };
    const denied = await resolveNonPublicLetterIds(
      letters,
      ['l-ok', 'l-draft', 'l-conf', 'l-del', 'l-sec'],
      projects as never,
    );
    expect(letters.visibilityRows).toHaveBeenCalledTimes(1);
    expect(denied.has('l-ok')).toBe(false);
    expect(denied.has('l-draft')).toBe(true);
    expect(denied.has('l-conf')).toBe(true);
    expect(denied.has('l-del')).toBe(true);
    expect(denied.has('l-sec')).toBe(true);
    expect(await resolveNonPublicLetterIds(letters, [], projects as never)).toEqual(new Set());
  });

  it('joinLetterAsObserverTx проверяет expectedProjectId/секретность и публикует строгий payload LETTER_PARTICIPANTS_CHANGED', async () => {
    const eventBus = { emit: vi.fn(async () => undefined) };
    const openProjects = {
      visibilityOf: vi.fn(async () => 'open' as const),
      rolesIn: vi.fn(async () => ({})),
    };
    const tx = {
      $queryRaw: vi.fn(async () => [
        {
          reg_number: 'Вх-12',
          subject: 'Запрос',
          project_id: 'p-1',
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
    // Смена проекта в гонке — отказ.
    expect(
      await joinLetterAsObserverTx(
        tx as never,
        'l-1',
        'u-obs',
        eventBus as never,
        'p-other',
        openProjects as never,
      ),
    ).toBe('forbidden');

    const status = await joinLetterAsObserverTx(
      tx as never,
      'l-1',
      'u-obs',
      eventBus as never,
      'p-1',
      openProjects as never,
    );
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
