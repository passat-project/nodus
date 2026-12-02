// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, Paginated } from '@nodus/contracts';

import { api } from '../api-client.js';
import { chatKeys } from './chat-keys.js';
import type { HistoryPage } from './feed-merge.js';
import { ensureHistoryUntil, ensureOlderPage, hasOlderMessages } from './messages-history.js';

vi.mock('../api-client.js', () => ({ api: vi.fn() }));

/**
 * Догрузка истории в плоский кэш (#307): страница старее границы преппен-
 * дится, курсор/маркер обновляются, повторный вызов в полёте — один запрос.
 */

const CONV = '11111111-1111-4111-8111-111111111111';
const ROOT = '33333333-3333-4333-8333-333333333333';

const m = (id: string, seq: number): ChatMessage => ({
  id,
  conversationId: CONV,
  seq,
  clientMessageId: id,
  author: { id: 'u1', displayName: 'Автор', avatarUrl: null },
  text: `текст ${id}`,
  replyToId: null,
  reply: null,
  threadRootId: null,
  threadRepliesCount: 0,
  reactions: [],
  attachments: [],
  editedAt: null,
  deletedAt: null,
  pinned: false,
  forwardedFrom: null,
  readAt: null,
  readBy: [],
  urgent: false,
  mentionedUserIds: [],
  linkPreview: null,
  createdAt: '2026-10-07T10:00:00Z',
});

describe('ensureOlderPage (#307)', () => {
  beforeEach(() => {
    vi.mocked(api).mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('преппендит страницу старее границы и обновляет курсор+маркер', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<HistoryPage>(chatKeys.messages(CONV), {
      items: [m('w1', 101), m('w2', 102)],
      nextCursor: 'cur-100',
    });
    vi.mocked(api).mockResolvedValue({
      items: [m('o1', 51), m('o2', 52)],
      nextCursor: 'cur-50',
    });

    await expect(ensureOlderPage(client, CONV)).resolves.toBe(true);

    expect(vi.mocked(api).mock.calls[0]?.[0]).toContain(`cursor=cur-100`);
    expect(vi.mocked(api).mock.calls[0]?.[0]).toContain(`limit=50`);
    const data = client.getQueryData<HistoryPage>(chatKeys.messages(CONV));
    expect(data?.items.map((x) => x.id)).toEqual(['o1', 'o2', 'w1', 'w2']);
    expect(data?.nextCursor).toBe('cur-50');
    expect(data?.oldestLoadedSeq).toBe(51);
  });

  it('тред грузит с threadRootId и кладёт в свой ключ', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<HistoryPage>(chatKeys.thread(CONV, ROOT), {
      items: [m('r1', 30)],
      nextCursor: 'cur-29',
    });
    vi.mocked(api).mockResolvedValue({ items: [m('r0', 10)], nextCursor: null });

    await expect(ensureOlderPage(client, CONV, ROOT)).resolves.toBe(true);

    expect(vi.mocked(api).mock.calls[0]?.[0]).toContain(`threadRootId=${ROOT}`);
    const data = client.getQueryData<HistoryPage>(chatKeys.thread(CONV, ROOT));
    expect(data?.items.map((x) => x.id)).toEqual(['r0', 'r1']);
    expect(data?.nextCursor).toBeNull();
  });

  it('тред с корнем первым и >1 страницей истории двигает курсор и держит корень первым (#1089)', async () => {
    // Первая страница треда начинается с корня (seq=10), а ответы начинаются с 111.
    // При 2+ страницах истории (nextCursor !== null) корень не должен
    // подменять prevOldest и не должен уходить в середину массива после преппенда.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<HistoryPage>(chatKeys.thread(CONV, ROOT), {
      items: [m(ROOT, 10), m('r91', 111), m('r170', 190)],
      nextCursor: 'cur-111',
    });
    vi.mocked(api)
      .mockResolvedValueOnce({ items: [m('r41', 61), m('r90', 110)], nextCursor: 'cur-61' })
      .mockResolvedValueOnce({ items: [m('r1', 21), m('r40', 60)], nextCursor: null });

    await expect(ensureOlderPage(client, CONV, ROOT)).resolves.toBe(true);
    const afterFirst = client.getQueryData<HistoryPage>(chatKeys.thread(CONV, ROOT));
    expect(afterFirst?.items.map((x) => x.id)).toEqual([ROOT, 'r41', 'r90', 'r91', 'r170']);
    expect(afterFirst?.nextCursor).toBe('cur-61');
    expect(afterFirst?.oldestLoadedSeq).toBe(61);

    await expect(ensureOlderPage(client, CONV, ROOT)).resolves.toBe(true);
    expect(vi.mocked(api).mock.calls[1]?.[0]).toContain('cursor=cur-61');
    const afterSecond = client.getQueryData<HistoryPage>(chatKeys.thread(CONV, ROOT));
    expect(afterSecond?.items.map((x) => x.id)).toEqual([
      ROOT,
      'r1',
      'r40',
      'r41',
      'r90',
      'r91',
      'r170',
    ]);
    expect(afterSecond?.nextCursor).toBeNull();
    expect(afterSecond?.oldestLoadedSeq).toBe(21);
  });

  it('исчерпание (nextCursor=null) и пустой кэш — false без запроса', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<HistoryPage>(chatKeys.messages(CONV), {
      items: [m('a', 1)],
      nextCursor: null,
    });
    await expect(ensureOlderPage(client, CONV)).resolves.toBe(false);
    await expect(ensureOlderPage(client, '00000000-0000-4000-8000-000000000000')).resolves.toBe(
      false,
    );
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });

  it('сетевой отказ — false, кэш не тронут; повтор позже сможет загрузить', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<HistoryPage>(chatKeys.messages(CONV), {
      items: [m('w1', 5)],
      nextCursor: 'cur-4',
    });
    vi.mocked(api).mockRejectedValue(new Error('offline'));

    await expect(ensureOlderPage(client, CONV)).resolves.toBe(false);
    expect(client.getQueryData<HistoryPage>(chatKeys.messages(CONV))?.items).toHaveLength(1);
  });

  it('параллельные вызовы одного ключа — один полёт (общий промис)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<HistoryPage>(chatKeys.messages(CONV), {
      items: [m('w1', 5)],
      nextCursor: 'cur-4',
    });
    let resolveApi!: (v: Paginated<ChatMessage>) => void;
    vi.mocked(api).mockReturnValue(
      new Promise((res) => {
        resolveApi = res;
      }),
    );

    const first = ensureOlderPage(client, CONV);
    const second = ensureOlderPage(client, CONV);
    resolveApi({ items: [m('o1', 1)], nextCursor: null });
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(vi.mocked(api)).toHaveBeenCalledTimes(1);
  });
});

describe('hasOlderMessages (#307)', () => {
  it('true при живой границе, false при исчерпании/пустом кэше', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    expect(hasOlderMessages(client, CONV)).toBe(false);
    client.setQueryData<HistoryPage>(chatKeys.messages(CONV), {
      items: [m('a', 1)],
      nextCursor: 'cur',
    });
    expect(hasOlderMessages(client, CONV)).toBe(true);
    expect(hasOlderMessages(client, CONV, ROOT)).toBe(false);
  });
});

describe('ensureHistoryUntil — тихий пакетный бэкфилл до цели (#1134)', () => {
  beforeEach(() => {
    vi.mocked(api).mockReset();
  });

  it('собирает несколько страниц по 100 в память и вливает в кэш ОДНИМ setQueryData по ASC', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<HistoryPage>(chatKeys.messages(CONV), {
      items: [m('m300', 300)],
      nextCursor: 'cur-299',
    });
    const setSpy = vi.spyOn(client, 'setQueryData');
    vi.mocked(api)
      .mockResolvedValueOnce({ items: [m('m200', 200), m('m250', 250)], nextCursor: 'cur-199' })
      .mockResolvedValueOnce({ items: [m('m100', 100), m('m150', 150)], nextCursor: 'cur-99' });

    await expect(ensureHistoryUntil(client, CONV, null, 'm100', 10)).resolves.toBe(true);

    // Ровно ОДНО обновление кэша — лента не дёргается на промежуточной странице.
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api).mock.calls[0]?.[0]).toContain('limit=100');
    const data = client.getQueryData<HistoryPage>(chatKeys.messages(CONV));
    expect(data?.items.map((x) => x.id)).toEqual(['m100', 'm150', 'm200', 'm250', 'm300']);
    expect(data?.nextCursor).toBe('cur-99');
    expect(data?.oldestLoadedSeq).toBe(100);
  });

  it('цель уже в кэше — true без сетевых запросов', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<HistoryPage>(chatKeys.messages(CONV), {
      items: [m('m100', 100), m('m200', 200)],
      nextCursor: 'cur-99',
    });
    await expect(ensureHistoryUntil(client, CONV, null, 'm100')).resolves.toBe(true);
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });

  it('история исчерпана без цели — false, загруженные страницы сохранены в кэше', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<HistoryPage>(chatKeys.messages(CONV), {
      items: [m('m200', 200)],
      nextCursor: 'cur-199',
    });
    vi.mocked(api).mockResolvedValueOnce({ items: [m('m100', 100)], nextCursor: null });

    await expect(ensureHistoryUntil(client, CONV, null, 'missing', 10)).resolves.toBe(false);
    const data = client.getQueryData<HistoryPage>(chatKeys.messages(CONV));
    expect(data?.items.map((x) => x.id)).toEqual(['m100', 'm200']);
    expect(data?.nextCursor).toBeNull();
  });

  it('гонка: опоздавший ensureOlderPage после ensureHistoryUntil не откатывает nextCursor', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<HistoryPage>(chatKeys.messages(CONV), {
      items: [m('m300', 300)],
      nextCursor: 'cur-299',
    });
    let resolveSlowOlder!: (v: Paginated<ChatMessage>) => void;
    vi.mocked(api)
      .mockReturnValueOnce(
        new Promise((res) => {
          resolveSlowOlder = res;
        }),
      )
      .mockResolvedValueOnce({ items: [m('m200', 200)], nextCursor: 'cur-199' })
      .mockResolvedValueOnce({ items: [m('m100', 100)], nextCursor: null });

    const slowOlder = ensureOlderPage(client, CONV);
    // Глубокий бэкфилл прошёл до самого начала истории (`nextCursor: null`).
    await expect(ensureHistoryUntil(client, CONV, null, 'm100', 10)).resolves.toBe(true);
    expect(client.getQueryData<HistoryPage>(chatKeys.messages(CONV))?.nextCursor).toBeNull();

    // Опоздавший ответ верхней страницы с более свежим курсором и пересечением.
    resolveSlowOlder({ items: [m('m200', 200), m('m250', 250)], nextCursor: 'cur-199' });
    await expect(slowOlder).resolves.toBe(true);

    const data = client.getQueryData<HistoryPage>(chatKeys.messages(CONV));
    expect(data?.nextCursor).toBeNull();
    expect(data?.items.map((x) => x.id)).toEqual(['m100', 'm200', 'm250', 'm300']);
  });

  it('гонка с ненулевым курсором: опоздавший более свежий nextCursor не откатывает более старый', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<HistoryPage>(chatKeys.messages(CONV), {
      items: [m('m300', 300), m('pending-opt', 0)],
      nextCursor: 'cur-299',
    });
    let resolveSlowOlder!: (v: Paginated<ChatMessage>) => void;
    vi.mocked(api)
      .mockReturnValueOnce(
        new Promise((res) => {
          resolveSlowOlder = res;
        }),
      )
      .mockResolvedValueOnce({ items: [m('m200', 200)], nextCursor: 'cur-199' })
      .mockResolvedValueOnce({ items: [m('m100', 100)], nextCursor: 'cur-99' });

    const slowOlder = ensureOlderPage(client, CONV);
    await expect(ensureHistoryUntil(client, CONV, null, 'm100', 10)).resolves.toBe(true);
    expect(client.getQueryData<HistoryPage>(chatKeys.messages(CONV))?.nextCursor).toBe('cur-99');

    resolveSlowOlder({ items: [m('m200', 200), m('m250', 250)], nextCursor: 'cur-199' });
    await expect(slowOlder).resolves.toBe(true);

    const data = client.getQueryData<HistoryPage>(chatKeys.messages(CONV));
    expect(data?.nextCursor).toBe('cur-99');
    expect(data?.oldestLoadedSeq).toBe(100);
    // Оптимистичное сообщение (`seq === 0`) обязано остаться в самом хвосте, не уехать в индекс 0.
    expect(data?.items.map((x) => x.id)).toEqual(['m100', 'm200', 'm250', 'm300', 'pending-opt']);
  });
});
