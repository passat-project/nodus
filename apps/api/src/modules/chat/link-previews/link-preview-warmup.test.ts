import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { previewMock } = vi.hoisted(() => ({
  previewMock: vi.fn(),
}));
vi.mock('linkpeek', () => ({
  preview: previewMock,
  LinkpeekError: class LinkpeekError extends Error {
    constructor(public code: string) {
      super(code);
    }
  },
  validateUrl: vi.fn(),
  isPrivateHost: vi.fn((host: string) => host === 'localhost' || /^\d+\./.test(host)),
}));
vi.mock('./safe-fetch.js', () => ({
  SsrfBlockedError: class SsrfBlockedError extends Error {},
  ssrfGuardedFetch: vi.fn(),
  ssrfGuardedAgent: vi.fn(() => ({})),
  disposeSsrfAgent: vi.fn(async () => undefined),
}));

import { LinkPreviewRepository } from './link-preview.repository.js';
import { LinkPreviewService, type LinkPreviewWarmupTarget } from './link-preview.service.js';

/** Тесты stale-while-revalidate и ленивого допрогрева превью ссылок (#1675). */

function makeService(rows: Map<string, unknown>, over: Record<string, unknown> = {}) {
  const repo = {
    findAlive: vi.fn(async () => rows),
    findForDisplay: vi.fn(async () => rows),
    existsAny: vi.fn(async () => new Set<string>()),
    markPending: vi.fn(async () => undefined),
    upsertReady: vi.fn(async () => ({ previousImageFileId: null, changed: true })),
    upsertFailed: vi.fn(async () => undefined),
    upsertBlocked: vi.fn(async () => undefined),
    ...over,
  };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const rateLimiter = { allow: vi.fn(async () => true) };
  const queue = {
    enqueue: vi.fn(async () => true),
  };
  const svc = new LinkPreviewService(
    repo as never,
    eventBus as never,
    { run: vi.fn(async (cb: (tx: string) => unknown) => cb('tx')) } as never,
    { fileContentUrl: vi.fn((id: string) => `/files/${id}`) } as never,
    { save: vi.fn(async () => ({ fileId: 'f-1' })) } as never,
    rateLimiter as never,
    { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() } as never,
    queue as never,
  );
  return { svc, repo, queue, eventBus, rateLimiter };
}

function target(rawUrl: string): LinkPreviewWarmupTarget {
  return {
    conversationId: '00000000-0000-4000-8000-0000000000c1',
    messageId: '00000000-0000-4000-8000-0000000000m1',
    rawUrl,
    authorId: '00000000-0000-4000-8000-0000000000a1',
  };
}

function row(normalizedUrl: string, over: Record<string, unknown> = {}) {
  return {
    normalizedUrl,
    status: 'ready',
    title: 'Старый заголовок',
    description: 'Описание',
    siteName: 'example.com',
    imageFileId: 'img-1',
    faviconFileId: null,
    fetchedAt: new Date('2026-12-01T00:00:00.000Z'),
    expiresAt: new Date('2026-12-02T00:00:00.000Z'),
    isExpired: true,
    ...over,
  };
}

describe('LinkPreviewService SWR и ленивый допрогрев (#1675)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-19T12:00:00.000Z'));
    previewMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('просроченный ready показывается сразу (SWR) и один раз ставится на фоновое обновление', async () => {
    const expiredUrl = 'https://docs.google.com/document/d/123/edit';
    const { svc, queue } = makeService(new Map([[expiredUrl, row(expiredUrl)]]));

    const first = await svc.previewsForUrls([expiredUrl], [target(expiredUrl)]);
    expect(first.get(expiredUrl)).toMatchObject({
      status: 'ready',
      title: 'Старый заголовок',
      imageUrl: '/files/img-1',
    });
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
    expect(queue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ rawUrl: expiredUrl, normalizedUrl: expiredUrl, isWarmup: true }),
    );

    // Повторное открытие в пределах часа не спамит очередь.
    await svc.previewsForUrls([expiredUrl], [target(expiredUrl)]);
    expect(queue.enqueue).toHaveBeenCalledTimes(1);

    // Спустя час разрешён повторный фоновый допрогрев.
    vi.advanceTimersByTime(3600 * 1000 + 1);
    await svc.previewsForUrls([expiredUrl], [target(expiredUrl)]);
    expect(queue.enqueue).toHaveBeenCalledTimes(2);
  });

  it('отсутствующий URL ставится на допрогрев; свежие, blocked и сверх лимита пачки (10) — нет', async () => {
    const missingUrl = 'https://github.com/org/repo';
    const freshUrl = 'https://fresh.example.com/';
    const blockedUrl = 'https://192.168.0.1/';
    const { svc, queue } = makeService(
      new Map([
        [freshUrl, row(freshUrl, { isExpired: false })],
        [blockedUrl, row(blockedUrl, { status: 'blocked', expiresAt: null, isExpired: false })],
      ]),
    );

    const map = await svc.previewsForUrls(
      [missingUrl, freshUrl, blockedUrl],
      [target(missingUrl), target(freshUrl), target(blockedUrl)],
    );

    expect(map.get(missingUrl)).toMatchObject({ status: 'pending', siteName: 'github.com' });
    expect(map.get(freshUrl)).toMatchObject({ status: 'ready', title: 'Старый заголовок' });
    expect(map.get(blockedUrl)).toMatchObject({ status: 'blocked', title: null });
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
    // Новый отсутствующий URL не получает обход rate limit (isWarmup: false, #1711).
    expect(queue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ rawUrl: missingUrl, isWarmup: false }),
    );

    // Лимит пачки WARMUP_MAX_PER_CALL = 10 на один вызов.
    const many = Array.from({ length: 15 }, (_, i) => `https://bulk-${i}.example.com/`);
    await svc.previewsForUrls(many, many.map(target));
    expect(queue.enqueue).toHaveBeenCalledTimes(11);
  });

  it('при ошибке Redis в enqueue cooldown снимается, чтобы следующий просмотр повторил попытку', async () => {
    const url = 'https://retry.example.com/';
    const { svc, queue } = makeService(new Map());
    queue.enqueue.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    await svc.previewsForUrls([url], [target(url)]);
    await Promise.resolve();
    await svc.previewsForUrls([url], [target(url)]);
    expect(queue.enqueue).toHaveBeenCalledTimes(2);
  });

  it('сбой фонового SWR-обновления не перетирает живую ready-карточку на failed и не шлёт WS', async () => {
    const url = 'https://keep.example.com/doc';
    const { svc, eventBus, rateLimiter } = makeService(new Map([[url, row(url)]]));
    previewMock.mockResolvedValue({
      statusCode: 503,
      title: 'Service Unavailable',
      description: null,
      siteName: 'keep.example.com',
      image: null,
    });

    await svc.processJob({
      ...target(url),
      normalizedUrl: url,
      isWarmup: true,
    });

    // isWarmup не тратит лимит автора старого сообщения и не шлёт противоречивый WS `failed`.
    expect(rateLimiter.allow).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('неизменившееся ready-превью при обновлении не шлёт повторное WS-событие', async () => {
    const url = 'https://same.example.com/doc';
    const { svc, eventBus } = makeService(new Map([[url, row(url)]]), {
      upsertReady: vi.fn(async () => ({ previousImageFileId: null, changed: false })),
    });
    previewMock.mockResolvedValue({
      statusCode: 200,
      title: 'Старый заголовок',
      description: 'Описание',
      siteName: 'example.com',
      image: null,
    });

    await svc.processJob({ ...target(url), normalizedUrl: url, isWarmup: true });
    expect(eventBus.emit).not.toHaveBeenCalled();
  });
});

describe('LinkPreviewRepository SQL-инварианты SWR (#1675)', () => {
  it('findForDisplay сохраняет просроченные ready, уборка не трогает ready, upsertFailed бережёт ready и blocked', async () => {
    const queries: string[] = [];
    const tx = {
      $queryRaw: vi.fn(async (sql: { strings: readonly string[] }) => {
        queries.push(sql.strings.join('?'));
        return [];
      }),
      $executeRaw: vi.fn(async (sql: { strings: readonly string[] }) => {
        queries.push(sql.strings.join('?'));
        return 0;
      }),
    };
    const prisma = {
      $queryRaw: tx.$queryRaw,
      $executeRaw: tx.$executeRaw,
      $transaction: vi.fn(async (cb: (client: typeof tx) => unknown) => cb(tx)),
    };
    const repo = new LinkPreviewRepository(prisma as never);

    await repo.findForDisplay(['https://example.com/']);
    const findSql = queries.splice(0).join('\n');
    expect(findSql).toContain("status = 'ready'");
    expect(findSql).toContain('isExpired');

    await repo.findExpiredImageFileIds();
    const findExpiredSql = queries.splice(0).join('\n');
    expect(findExpiredSql).toContain("status <> 'ready'");

    await repo.clearExpiredImageFileIds();
    const clearExpiredSql = queries.splice(0).join('\n');
    expect(clearExpiredSql).toContain("status <> 'ready'");
    expect(clearExpiredSql).toContain('FOR UPDATE');

    await repo.upsertFailed('https://example.com/');
    const upsertFailedSql = queries.splice(0).join('\n');
    expect(upsertFailedSql).toContain('ON CONFLICT (normalized_url) DO NOTHING');
    expect(upsertFailedSql).toContain('FOR UPDATE');
    expect(upsertFailedSql).toContain("status IN ('ready', 'blocked')");
    expect(upsertFailedSql).toContain('GREATEST(COALESCE(expires_at, now())');

    await repo.upsertBlocked('https://example.com/');
    const upsertBlockedSql = queries.splice(0).join('\n');
    expect(upsertBlockedSql).toContain('ON CONFLICT (normalized_url) DO NOTHING');
    expect(upsertBlockedSql).toContain('FOR UPDATE');
    expect(upsertBlockedSql).toContain('image_file_id = NULL');

    const saved = await repo.upsertReady('https://example.com/', {
      title: 'T',
      description: null,
      siteName: 'example.com',
      imageFileId: null,
    });
    const upsertReadySql = queries.splice(0).join('\n');
    expect(saved).toEqual({ previousImageFileId: null, changed: true });
    expect(upsertReadySql).toContain('ON CONFLICT (normalized_url) DO NOTHING');
    expect(upsertReadySql).toContain('FOR UPDATE');
    expect(prisma.$transaction).toHaveBeenCalledTimes(3);
  });
});
