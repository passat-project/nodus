import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { CORRESPONDENCE_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';

import { lettersKeys } from '../api/letters-keys.js';
import { pushLetterKeys } from './letter-invalidation.js';

const LETTER = '00000000-0000-4000-8000-0000000000a1';
const OTHER_LETTER = '00000000-0000-4000-8000-0000000000a2';

const event = (type: string, payload: Record<string, unknown>): RealtimeEnvelope =>
  ({ type, payload, seq: 1, ts: '2026-11-29T00:00:00.000Z' }) as RealtimeEnvelope;

interface Call {
  kind: 'invalidate' | 'remove';
  key: string;
  refetchType?: string;
}

/** queryClient-шпион: фиксирует вызовы с опциями (кэшей нет — не нужны). */
function fakeClient(): { client: QueryClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    invalidateQueries: (arg: { queryKey: readonly unknown[]; refetchType?: string }) => {
      calls.push({
        kind: 'invalidate',
        key: JSON.stringify(arg.queryKey),
        refetchType: arg.refetchType,
      });
      return Promise.resolve();
    },
    removeQueries: (arg: { queryKey: readonly unknown[] }) => {
      calls.push({ kind: 'remove', key: JSON.stringify(arg.queryKey) });
    },
  };
  return { client: client as unknown as QueryClient, calls };
}

const keysOf = (calls: Call[]): string[] => calls.map((call) => call.key);

describe('pushLetterKeys (#463): карточка и журналы писем живые', () => {
  it('событие карточки: деталь, переходы, действия, история, ёлочка, поручения, счётчики и списки (#463, #465)', () => {
    const cases = [
      { type: CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED, expectedRefetch: 'active' },
      { type: CORRESPONDENCE_EVENTS.LETTER_HOLDERS_CHANGED, expectedRefetch: 'active' },
      { type: CORRESPONDENCE_EVENTS.LETTER_UPDATED, expectedRefetch: 'none' },
    ] as const;
    for (const { type, expectedRefetch } of cases) {
      const { client, calls } = fakeClient();
      expect(pushLetterKeys(client, event(type, { letterId: LETTER })), type).toBe(true);
      expect(keysOf(calls), type).toEqual([
        JSON.stringify(lettersKeys.detail(LETTER)),
        JSON.stringify(lettersKeys.transitions(LETTER)),
        JSON.stringify(lettersKeys.actions(LETTER)),
        JSON.stringify(lettersKeys.history(LETTER)),
        JSON.stringify(lettersKeys.tree(LETTER)),
        JSON.stringify(lettersKeys.assignments(LETTER)),
        JSON.stringify(lettersKeys.counters()),
        JSON.stringify(lettersKeys.lists()),
      ]);
      expect(calls.at(-1)?.refetchType, type).toBe(expectedRefetch);
    }
  });

  it('letter_deleted: деталь выбрасывается из кэша, счётчики и списки обновляются', () => {
    const { client, calls } = fakeClient();
    expect(
      pushLetterKeys(client, event(CORRESPONDENCE_EVENTS.LETTER_DELETED, { letterId: LETTER })),
    ).toBe(true);
    expect(calls).toEqual([
      { kind: 'remove', key: JSON.stringify(lettersKeys.detail(LETTER)) },
      { kind: 'invalidate', key: JSON.stringify(lettersKeys.counters()), refetchType: undefined },
      { kind: 'invalidate', key: JSON.stringify(lettersKeys.lists()), refetchType: 'active' },
    ]);
  });

  it('событие ящика и чужой домен кэш писем не трогают', () => {
    const { client, calls } = fakeClient();
    const mailFailed = event(CORRESPONDENCE_EVENTS.MAIL_SYNC_FAILED, {
      sourceId: LETTER,
      sourceCode: 'chancery',
      error: 'IMAP timeout',
      attempts: 3,
    });
    expect(pushLetterKeys(client, mailFailed)).toBe(false);
    expect(pushLetterKeys(client, event('task.updated', { letterId: LETTER }))).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe('lettersKeys.assignmentsAll (#463): префикс всех блоков «Поручения»', () => {
  it('задевает поручения всех писем и не трогает детали', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(lettersKeys.assignments(LETTER), { items: [] });
    client.setQueryData(lettersKeys.assignments(OTHER_LETTER), { items: [] });
    client.setQueryData(lettersKeys.detail(LETTER), { id: LETTER });

    await client.invalidateQueries({ queryKey: lettersKeys.assignmentsAll() });

    expect(client.getQueryState(lettersKeys.assignments(LETTER))?.isInvalidated).toBe(true);
    expect(client.getQueryState(lettersKeys.assignments(OTHER_LETTER))?.isInvalidated).toBe(true);
    // Блок «Поручения» — отдельный запрос: карточка письма лишний раз не рефечится.
    expect(client.getQueryState(lettersKeys.detail(LETTER))?.isInvalidated).toBe(false);
  });
});
