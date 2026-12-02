// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  FEED_POSITION_TTL_MS,
  feedPositionFor,
  useFeedPositionStore,
} from './feed-position-store.js';

const STORAGE = 'nodus-feed-positions-v1';
const USER = 'u1';
const SCOPE = 'conversation:c1';
const place = { messageId: 'm5', seq: 5, offset: -12 };

beforeEach(() => {
  useFeedPositionStore.setState({ byUser: {} });
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('место чтения ленты — хранилище (#1135)', () => {
  it('запись и чтение по пользователю и ленте', () => {
    useFeedPositionStore.getState().save(USER, SCOPE, place);
    const saved = feedPositionFor(USER, SCOPE);
    expect(saved).toMatchObject(place);
    expect(typeof saved?.at).toBe('number');
    // Другой сотрудник на том же ПК и другая беседа места не видят.
    expect(feedPositionFor('u2', SCOPE)).toBeNull();
    expect(feedPositionFor(USER, 'conversation:c2')).toBeNull();
  });

  it('снятие места; повторное снятие молчит', () => {
    useFeedPositionStore.getState().save(USER, SCOPE, place);
    useFeedPositionStore.getState().clear(USER, SCOPE);
    expect(feedPositionFor(USER, SCOPE)).toBeNull();
    useFeedPositionStore.getState().clear(USER, SCOPE);
    expect(feedPositionFor(USER, SCOPE)).toBeNull();
  });

  it('место живёт неделю: на границе ещё действует, старше — забыто', () => {
    const now = Date.now();
    useFeedPositionStore.getState().save(USER, SCOPE, place);
    const at = feedPositionFor(USER, SCOPE, now)?.at ?? 0;
    expect(feedPositionFor(USER, SCOPE, at + FEED_POSITION_TTL_MS)).not.toBeNull();
    expect(feedPositionFor(USER, SCOPE, at + FEED_POSITION_TTL_MS + 1)).toBeNull();
  });

  it('без пользователя места нет', () => {
    useFeedPositionStore.getState().save(USER, SCOPE, place);
    expect(feedPositionFor(undefined, SCOPE)).toBeNull();
  });

  it('на пользователя помнится не более 80 лент — самые свежие', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    for (let i = 0; i < 81; i++) {
      vi.setSystemTime(Date.now() + 1000);
      useFeedPositionStore.getState().save(USER, `conversation:c${i}`, {
        ...place,
        messageId: `m${i}`,
      });
    }
    const scopes = useFeedPositionStore.getState().byUser[USER] ?? {};
    expect(Object.keys(scopes)).toHaveLength(80);
    expect(scopes['conversation:c0']).toBeUndefined(); // самая старая запись
    expect(scopes['conversation:c80']).toBeDefined();
  });

  it('сохранённый груз с битой записью: место одной беседы отброшено, соседние живут', async () => {
    localStorage.setItem(
      STORAGE,
      JSON.stringify({
        state: {
          byUser: {
            [USER]: {
              'conversation:c1': { messageId: 'm5', seq: 'пять', offset: -12, at: 1 },
              'conversation:c2': { messageId: 'm6', seq: 6, offset: -12, at: Date.now() },
            },
            broken: 'не объект',
          },
        },
        version: 1,
      }),
    );
    vi.resetModules();
    const fresh = await import('./feed-position-store.js');
    expect(fresh.feedPositionFor(USER, 'conversation:c1')).toBeNull();
    expect(fresh.feedPositionFor(USER, 'conversation:c2')).toMatchObject({ messageId: 'm6' });
    expect(fresh.useFeedPositionStore.getState().byUser.broken).toEqual({});
  });
});
