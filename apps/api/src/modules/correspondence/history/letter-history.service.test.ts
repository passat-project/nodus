import { describe, expect, it, vi } from 'vitest';
import { CORRESPONDENCE_EVENTS, Permission, type AuthUser } from '@nodus/contracts';

import { LetterHistoryService } from './letter-history.service.js';

const USER: AuthUser = {
  id: 'u-1',
  email: 'u@n.by',
  displayName: 'Регистратор',
  permissions: [Permission.CORRESPONDENCE_REGISTER],
};

describe('LetterHistoryService — зеркальное событие второй стороны связи (#1454)', () => {
  it('пропускает события correspondence.letter_relations_changed с counterpart: true', async () => {
    const query = {
      visibleRow: vi.fn(async () => ({ id: 'l-target' })),
      visibleIds: vi.fn(async (_u: unknown, ids: readonly string[]) => new Set(ids)),
    };
    const letters = {
      visibilityRows: vi.fn(async () => [
        {
          id: 'l-source',
          direction: 'outgoing',
          confidential: false,
          deletedAt: null,
          registeredAt: new Date('2026-12-10T10:00:00Z'),
          createdBy: 'u-1',
        },
      ]),
      participants: vi.fn(async () => []),
      refs: vi.fn(async () => [{ id: 'l-source', regNumber: 'Исх-2026/1', subject: 'Ответ' }]),
    };
    const repo = {
      page: vi.fn(async () => [
        {
          id: 'ev-mirror',
          seq: 2n,
          type: CORRESPONDENCE_EVENTS.LETTER_RELATIONS_CHANGED,
          actorId: 'u-1',
          payload: {
            letterId: 'l-target',
            relatedLetterId: 'l-source',
            kind: 'reply_to',
            action: 'linked',
            counterpart: true,
          },
          createdAt: new Date('2026-12-12T10:00:00Z'),
        },
        {
          id: 'ev-own',
          seq: 1n,
          type: CORRESPONDENCE_EVENTS.LETTER_RELATIONS_CHANGED,
          actorId: 'u-1',
          payload: {
            letterId: 'l-target',
            relatedLetterId: 'l-source',
            kind: 'reply_to',
            action: 'linked',
          },
          createdAt: new Date('2026-12-12T09:00:00Z'),
        },
      ]),
    };
    const profiles = {
      findRefs: vi.fn(async () => [{ id: 'u-1', displayName: 'Регистратор', avatarUrl: null }]),
    };

    const service = new LetterHistoryService(
      repo as never,
      letters as never,
      query as never,
      profiles as never,
      {} as never,
      {} as never,
    );
    const res = await service.list(USER, 'l-target', undefined, 20);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.id).toBe('ev-own');
  });
});
