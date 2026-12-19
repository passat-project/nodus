import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LinkPreviewRepository } from './link-preview.repository.js';
import { LinkPreviewService, type LinkPreviewWarmupTarget } from './link-preview.service.js';

/** Тесты stale-while-revalidate и ленивого допрогрева превью ссылок (#1675). */

function makeService(rows: Map<string, unknown>) {
  const repo = {
    findAlive: vi.fn(async () => rows),
    findForDisplay: vi.fn(async () => rows),
    existsAny: vi.fn(async () => new Set<string>()),
    markPending: vi.fn(async () => undefined),
    upsertReady: vi.fn(async () => null),
    upsertFailed: vi.fn(async () => undefined),
    upsertBlocked: vi.fn(async () => undefined),
  };
  const queue = {
    enqueue: vi.fn(async () => undefined),
  };
  const svc = new LinkPreviewService(
    repo as never,
    { emit: vi.fn(async () => undefined) } as never,
    { run: vi.fn(async (cb: (tx: string) => unknown) => cb('tx')) } as never,
    { fileContentUrl: vi.fn((id: string) => `/files/${id}`) } as never,
    { save: vi.fn(async () => ({ fileId: 'f-1' })) } as never,
    { allow: vi.fn(async () => true) } as never,
    { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() } as never,
    queue as never,
  );
  return { svc, repo, queue };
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
      expect.objectContaining({ rawUrl: expiredUrl, normalizedUrl: expiredUrl }),
    );

    // Повторное открытие в пределах часа не спамит очередь.
    await svc.previewsForUrls([expiredUrl], [target(expiredUrl)]);
    expect(queue.enqueue).toHaveBeenCalledTimes(1);

    // Спустя час разрешён повторный фоновый допрогрев.
    vi.advanceTimersByTime(3600 * 1000 + 1);
    await svc.previewsForUrls([expiredUrl], [target(expiredUrl)]);
    expect(queue.enqueue).toHaveBeenCalledTimes(2);
  });

  it('отсутствующий URL отдаётся как pending и ставится на допрогрев; свежие и blocked — нет', async () => {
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
    expect(queue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ normalizedUrl: missingUrl }),
    );
  });
});

describe('LinkPreviewRepository SQL-инварианты SWR (#1675)', () => {
  it('findForDisplay сохраняет просроченные ready, а уборка картинок не трогает status=ready', async () => {
    const queries: string[] = [];
    const prisma = {
      $queryRaw: vi.fn(async (sql: { strings: readonly string[] }) => {
        queries.push(sql.strings.join('?'));
        return [];
      }),
      $executeRaw: vi.fn(async (sql: { strings: readonly string[] }) => {
        queries.push(sql.strings.join('?'));
        return 0;
      }),
    };
    const repo = new LinkPreviewRepository(prisma as never);

    await repo.findForDisplay(['https://example.com/']);
    await repo.findExpiredImageFileIds();
    await repo.clearExpiredImageFileIds();
    await repo.upsertFailed('https://example.com/');

    expect(queries[0]).toContain("status = 'ready'");
    expect(queries[0]).toContain('isExpired');
    expect(queries[1]).toContain("status <> 'ready'");
    expect(queries[2]).toContain("status <> 'ready'");
    expect(queries[3]).toContain("CASE WHEN link_previews.status = 'ready' THEN 'ready'");
  });
});
