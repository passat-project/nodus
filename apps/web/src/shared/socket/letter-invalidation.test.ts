import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it } from 'vitest';
import { CORRESPONDENCE_EVENTS, Permission, type RealtimeEnvelope } from '@nodus/contracts';

import { lettersKeys } from '../api/letters-keys.js';
import { useAuthStore } from '../auth-store.js';
import { counterpartiesKeys } from '../counterparties/keys.js';
import type { InvalidationTier, KeyBatcher } from './invalidation-batcher.js';
import { pushLetterKeys } from './letter-invalidation.js';

const LETTER = '00000000-0000-4000-8000-0000000000a1';
const OTHER_LETTER = '00000000-0000-4000-8000-0000000000a2';

const event = (type: string, payload: Record<string, unknown>): RealtimeEnvelope =>
  ({ type, payload, seq: 1, ts: '2026-11-29T00:00:00.000Z' }) as RealtimeEnvelope;

interface Call {
  kind: 'invalidate' | 'remove' | 'batch';
  key: string;
  tier?: InvalidationTier;
  refetchType?: string;
}

/** Шпион queryClient + KeyBatcher для проверки маршрутизации и батчинга писем. */
function fakeEnv(): { client: QueryClient; batcher: KeyBatcher; calls: Call[] } {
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
  const batcher: KeyBatcher = {
    push: (key, tier) => {
      calls.push({ kind: 'batch', key: JSON.stringify(key), tier });
    },
    flush: () => undefined,
    dispose: () => undefined,
  };
  return { client: client as unknown as QueryClient, batcher, calls };
}

describe('pushLetterKeys (#463, #465, PERF-13): батчинг и защита от broadcast-шторма', () => {
  beforeEach(() => {
    useAuthStore.setState({ user: null });
  });

  it('адресное событие карточки ставит карточку в feed-батч, а счётчики и списки в list-батч', () => {
    const { client, batcher, calls } = fakeEnv();
    expect(
      pushLetterKeys(
        batcher,
        client,
        event(CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED, { letterId: LETTER }),
      ),
    ).toBe(true);
    expect(calls).toEqual([
      { kind: 'batch', key: JSON.stringify(lettersKeys.detail(LETTER)), tier: 'feed' },
      { kind: 'batch', key: JSON.stringify(lettersKeys.transitions(LETTER)), tier: 'feed' },
      { kind: 'batch', key: JSON.stringify(lettersKeys.actions(LETTER)), tier: 'feed' },
      { kind: 'batch', key: JSON.stringify(lettersKeys.history(LETTER)), tier: 'feed' },
      { kind: 'batch', key: JSON.stringify(lettersKeys.tree(LETTER)), tier: 'feed' },
      { kind: 'batch', key: JSON.stringify(lettersKeys.assignments(LETTER)), tier: 'feed' },
      { kind: 'batch', key: JSON.stringify(lettersKeys.counters()), tier: 'list' },
      { kind: 'batch', key: JSON.stringify(lettersKeys.lists()), tier: 'list' },
    ]);
  });

  it('обновление полей письма перечитывает активные списки в list-батче, а служебное событие — только помечает stale (#1454)', () => {
    const updated = fakeEnv();
    pushLetterKeys(
      updated.batcher,
      updated.client,
      event(CORRESPONDENCE_EVENTS.LETTER_UPDATED, { letterId: LETTER }),
    );
    expect(updated.calls).toContainEqual({
      kind: 'batch',
      key: JSON.stringify(lettersKeys.lists()),
      tier: 'list',
    });
    expect(updated.calls).toContainEqual({
      kind: 'batch',
      key: JSON.stringify(counterpartiesKeys.all),
      tier: 'list',
    });

    const service = fakeEnv();
    pushLetterKeys(
      service.batcher,
      service.client,
      event(CORRESPONDENCE_EVENTS.LETTER_SEND_REQUESTED, { letterId: LETTER }),
    );
    expect(service.calls).toContainEqual({
      kind: 'invalidate',
      key: JSON.stringify(lettersKeys.lists()),
      refetchType: 'none',
    });
    expect(service.calls.some((call) => call.key === JSON.stringify(counterpartiesKeys.all))).toBe(
      false,
    );
  });

  it('инвалидация контрагентов триггерится только на события состава/участников писем, но не на вложения, press или держателей', () => {
    for (const eventType of [
      CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
      CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
      CORRESPONDENCE_EVENTS.LETTER_CLOSED_UNREGISTERED,
    ]) {
      const env = fakeEnv();
      pushLetterKeys(env.batcher, env.client, event(eventType, { letterId: LETTER }));
      expect(env.calls).toContainEqual({
        kind: 'batch',
        key: JSON.stringify(counterpartiesKeys.all),
        tier: 'list',
      });
    }

    for (const eventType of [
      CORRESPONDENCE_EVENTS.LETTER_ATTACHMENT_UPLOADED,
      CORRESPONDENCE_EVENTS.LETTER_PRESS_SUBMITTED,
      CORRESPONDENCE_EVENTS.LETTER_HOLDERS_CHANGED,
    ]) {
      const env = fakeEnv();
      pushLetterKeys(env.batcher, env.client, event(eventType, { letterId: LETTER }));
      expect(env.calls.some((call) => call.key === JSON.stringify(counterpartiesKeys.all))).toBe(
        false,
      );
    }
  });

  it('broadcast-регистрация письма не штормит GET /letters/counters у обычного сотрудника, но обновляет у регистратора', () => {
    // Обычный сотрудник: counters только помечаются stale без немедленного рефеча.
    useAuthStore.setState({
      user: { id: 'u1', email: 'u@n.by', displayName: 'Сотрудник', permissions: [] },
    });
    const regular = fakeEnv();
    pushLetterKeys(
      regular.batcher,
      regular.client,
      event(CORRESPONDENCE_EVENTS.LETTER_REGISTERED, { letterId: LETTER, broadcast: true }),
    );
    expect(regular.calls).toContainEqual({
      kind: 'invalidate',
      key: JSON.stringify(lettersKeys.counters()),
      refetchType: 'none',
    });

    // Регистратор канцелярии: counters уходят в list-батч (уменьшается бейдж «Новые»).
    useAuthStore.setState({
      user: {
        id: 'u2',
        email: 'reg@n.by',
        displayName: 'Регистратор',
        permissions: [Permission.CORRESPONDENCE_REGISTER],
      },
    });
    const registrar = fakeEnv();
    pushLetterKeys(
      registrar.batcher,
      registrar.client,
      event(CORRESPONDENCE_EVENTS.LETTER_REGISTERED, { letterId: LETTER, broadcast: true }),
    );
    expect(registrar.calls).toContainEqual({
      kind: 'batch',
      key: JSON.stringify(lettersKeys.counters()),
      tier: 'list',
    });
  });

  it('если карточка письма не открыта в реальном QueryClient, 6 карточных ключей не ставятся в батч', () => {
    const realClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const batched: string[] = [];
    const batcher: KeyBatcher = {
      push: (key) => batched.push(JSON.stringify(key)),
      flush: () => undefined,
      dispose: () => undefined,
    };

    pushLetterKeys(
      batcher,
      realClient,
      event(CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED, { letterId: LETTER }),
    );
    expect(batched).not.toContain(JSON.stringify(lettersKeys.detail(LETTER)));
    expect(batched).toContain(JSON.stringify(lettersKeys.lists()));
  });

  it('letter_deleted: деталь выбрасывается из кэша, счётчики и списки идут в батч', () => {
    const { client, batcher, calls } = fakeEnv();
    expect(
      pushLetterKeys(
        batcher,
        client,
        event(CORRESPONDENCE_EVENTS.LETTER_DELETED, { letterId: LETTER }),
      ),
    ).toBe(true);
    expect(calls).toEqual([
      { kind: 'remove', key: JSON.stringify(lettersKeys.detail(LETTER)) },
      { kind: 'batch', key: JSON.stringify(lettersKeys.counters()), tier: 'list' },
      { kind: 'batch', key: JSON.stringify(lettersKeys.lists()), tier: 'list' },
      { kind: 'batch', key: JSON.stringify(counterpartiesKeys.all), tier: 'list' },
    ]);
  });

  it('событие ящика и чужой домен кэш писем не трогают', () => {
    const { client, batcher, calls } = fakeEnv();
    const mailFailed = event(CORRESPONDENCE_EVENTS.MAIL_SYNC_FAILED, {
      sourceId: LETTER,
      sourceCode: 'chancery',
      error: 'IMAP timeout',
      attempts: 3,
    });
    expect(pushLetterKeys(batcher, client, mailFailed)).toBe(false);
    expect(pushLetterKeys(batcher, client, event('task.updated', { letterId: LETTER }))).toBe(
      false,
    );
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
    expect(client.getQueryState(lettersKeys.detail(LETTER))?.isInvalidated).toBe(false);
  });
});
