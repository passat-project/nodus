import { beforeEach, describe, expect, it, vi } from 'vitest';

const bullMocks = vi.hoisted(() => {
  const queueAdd = vi.fn();
  const queueAddBulk = vi.fn();
  const queueGetJob = vi.fn(async () => undefined);
  const queueGetJobCounts = vi.fn(async () => ({ wait: 0, active: 0, prioritized: 0, delayed: 0 }));
  const queueClose = vi.fn(async () => undefined);
  const redisDisconnect = vi.fn();
  const createRedisClient = vi.fn(() => ({ disconnect: redisDisconnect }));

  return {
    queueAdd,
    queueAddBulk,
    queueGetJob,
    queueGetJobCounts,
    queueClose,
    redisDisconnect,
    createRedisClient,
  };
});

vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    add = bullMocks.queueAdd;
    addBulk = bullMocks.queueAddBulk;
    getJob = bullMocks.queueGetJob;
    getJobCounts = bullMocks.queueGetJobCounts;
    close = bullMocks.queueClose;
  },
}));

vi.mock('../../../core/redis/redis-connection.js', () => ({
  createRedisClient: bullMocks.createRedisClient,
}));

import type { SearchSourceProvider } from '../../../core/ports/search-source.port.js';
import { syncLinkedFileDocuments } from '../search-index-apply.helper.js';
import { SearchIndexService } from '../search-index.service.js';
import { SearchEmbedAutonomyRepository } from './search-embed-autonomy.repository.js';
import {
  EMBED_SWEEP_LOW_WATERMARK,
  SearchEmbedAutonomySweeper,
} from './search-embed-autonomy.sweeper.js';
import { SEARCH_EMBED_PRIORITY, SearchEmbedQueue } from './search-embed.queue.js';

const mockLogger = { setContext: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() };

describe('backpressure SearchEmbedQueue и защита Redis от OOM (#1861)', () => {
  beforeEach(() => {
    process.env.REDIS_URL = 'redis://localhost:6379';
    process.env.SEARCH_EMBED_MAX_BACKFILL_QUEUE = '100';
    bullMocks.queueAdd.mockReset();
    bullMocks.queueAddBulk.mockReset();
    bullMocks.queueGetJob.mockReset();
    bullMocks.queueGetJob.mockResolvedValue(undefined);
    bullMocks.queueGetJobCounts.mockReset();
    bullMocks.queueGetJobCounts.mockResolvedValue({
      wait: 0,
      active: 0,
      prioritized: 0,
      delayed: 0,
    });
    mockLogger.warn.mockClear();
  });

  it('блокирует backfill-задачи при переполнении/ошибке Redis (fail-closed), но всегда пропускает живые fresh=1', async () => {
    bullMocks.queueGetJobCounts.mockResolvedValue({
      wait: 70,
      active: 10,
      prioritized: 15,
      delayed: 10,
    });
    const queue = new SearchEmbedQueue({ isAvailable: () => true } as never, mockLogger as never);

    expect(await queue.getPendingCount()).toBe(105);
    expect(await queue.enqueueSource('task', 't-1', SEARCH_EMBED_PRIORITY.backfill)).toBe(false);
    expect(
      await queue.enqueueSourcesBulk(
        [{ sourceType: 'file', sourceId: 'f-1' }],
        SEARCH_EMBED_PRIORITY.backfill,
      ),
    ).toBe(0);
    expect(
      await queue.enqueueChatConversationBackfill('conv-1', SEARCH_EMBED_PRIORITY.backfill),
    ).toBe(false);
    expect(bullMocks.queueAdd).not.toHaveBeenCalled();
    expect(bullMocks.queueAddBulk).not.toHaveBeenCalled();

    // Fail-closed: при ошибке getJobCounts возвращается null, backfill блокируется, но fresh=1 проходит.
    bullMocks.queueGetJobCounts.mockRejectedValueOnce(new Error('redis oom'));
    expect(await queue.getPendingCount()).toBeNull();
    const failClosedQueue = new SearchEmbedQueue(
      { isAvailable: () => true } as never,
      mockLogger as never,
    );
    bullMocks.queueGetJobCounts.mockRejectedValueOnce(new Error('redis oom'));
    expect(
      await failClosedQueue.enqueueSource('task', 't-fail', SEARCH_EMBED_PRIORITY.backfill),
    ).toBe(false);
    expect(
      await failClosedQueue.enqueueSource('letter', 'l-live', SEARCH_EMBED_PRIORITY.fresh),
    ).toBe(true);
    expect(bullMocks.queueAdd).toHaveBeenCalledOnce();
    await queue.onModuleDestroy();
    await failClosedQueue.onModuleDestroy();
  });
});

describe('SearchIndexService.scan с флагом enqueueEmbed=false (#1861)', () => {
  it('обновляет search_documents и сносит confidential/deleted чанки без заливки search-embed', async () => {
    const validDate = new Date('2026-12-25T10:00:00.000Z');
    const provider = {
      scan: vi.fn().mockResolvedValueOnce({
        rows: [
          {
            type: 'message',
            id: '11111111-1111-4111-8111-111111111111',
            title: 'Обычное сообщение',
            body: 'текст',
            keywords: '',
            payload: {},
            authorId: null,
            participantIds: [],
            aclKind: 'message',
            conversationId: 'conv-open',
            confidential: false,
            registered: true,
            sourceCreatedAt: validDate,
            sourceUpdatedAt: validDate,
          },
          {
            type: 'message',
            id: '22222222-2222-4222-8222-222222222222',
            title: 'Секретное сообщение',
            body: 'секрет',
            keywords: '',
            payload: {},
            authorId: null,
            participantIds: [],
            aclKind: 'message',
            conversationId: 'conv-secret',
            confidential: true,
            registered: true,
            sourceCreatedAt: validDate,
            sourceUpdatedAt: validDate,
          },
        ],
        next: null,
      }),
    } as unknown as SearchSourceProvider;

    const repository = {
      apply: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
      pruneExpiredTombstones: vi.fn().mockResolvedValue(0),
    };
    const chunksRepo = {
      deleteByConversation: vi.fn().mockResolvedValue(5),
      deleteBySource: vi.fn().mockResolvedValue(0),
      deleteBySources: vi.fn().mockResolvedValue(0),
      deleteMessageTextByMessageIds: vi.fn().mockResolvedValue(0),
      deleteStaleAttachmentChunks: vi.fn().mockResolvedValue(0),
      deleteStaleAttachmentChunksBatch: vi.fn().mockResolvedValue(0),
    };
    const embedQueue = {
      enqueueSource: vi.fn().mockResolvedValue(true),
      enqueueSourcesBulk: vi.fn().mockResolvedValue(1),
      enqueueChatConversationBackfill: vi.fn().mockResolvedValue(true),
    };
    const service = new SearchIndexService(
      repository as never,
      { get: () => provider } as never,
      mockLogger as never,
      chunksRepo as never,
      embedQueue as never,
    );

    const processed = await service.scan('message', { enqueueEmbed: false });
    expect(processed).toBe(2);
    expect(repository.apply).toHaveBeenCalledOnce();
    // Приватные чанки всё равно сносятся (ADR-0050), но в очередь search-embed ничего не попадает.
    expect(chunksRepo.deleteByConversation).toHaveBeenCalledWith('conv-secret');
    expect(embedQueue.enqueueSource).not.toHaveBeenCalled();
    expect(embedQueue.enqueueSourcesBulk).not.toHaveBeenCalled();
    expect(embedQueue.enqueueChatConversationBackfill).not.toHaveBeenCalled();
  });
});

describe('SearchEmbedAutonomySweeper (#1899)', () => {
  it('уважает порог глубины очереди и ставит пачку с приоритетом backfill', async () => {
    const repository = {
      findCandidates: vi.fn<
        (
          model: string,
          limit: number,
          exclude?: ReadonlyMap<string, readonly string[]>,
        ) => Promise<Array<{ sourceType: 'kb_page' | 'task'; sourceId: string }>>
      >(async () => [
        { sourceType: 'kb_page' as const, sourceId: 'kb-1' },
        { sourceType: 'task' as const, sourceId: 't-1' },
      ]),
    };
    const embedQueue = {
      getPendingCount: vi.fn(async () => EMBED_SWEEP_LOW_WATERMARK),
      enqueueSourcesBulk: vi.fn(async (rows: unknown[]) => rows.length),
    };
    const sweeper = new SearchEmbedAutonomySweeper(
      { isAvailable: () => true } as never,
      repository as never,
      embedQueue as never,
      mockLogger as never,
    );

    expect(await sweeper.sweepOnce()).toBe(0);
    expect(repository.findCandidates).not.toHaveBeenCalled();

    // Fail-closed: при null от Redis свипер не обращается к БД.
    embedQueue.getPendingCount.mockResolvedValueOnce(null as never);
    expect(await sweeper.sweepOnce()).toBe(0);
    expect(repository.findCandidates).not.toHaveBeenCalled();

    embedQueue.getPendingCount.mockResolvedValueOnce(15);
    expect(await sweeper.sweepOnce()).toBe(2);
    expect(embedQueue.enqueueSourcesBulk).toHaveBeenCalledWith(
      [
        { sourceType: 'kb_page', sourceId: 'kb-1' },
        { sourceType: 'task', sourceId: 't-1' },
      ],
      SEARCH_EMBED_PRIORITY.backfill,
    );

    // Повторный тик передаёт недавно поставленные ID в excludeIdsByType (защита от starvation).
    embedQueue.getPendingCount.mockResolvedValueOnce(0);
    repository.findCandidates.mockResolvedValueOnce([]);
    expect(await sweeper.sweepOnce()).toBe(0);
    const excludeArg = repository.findCandidates.mock.calls.at(-1)?.[2];
    expect(excludeArg?.get('kb_page')).toEqual(['kb-1']);
    expect(excludeArg?.get('task')).toEqual(['t-1']);

    // Ошибка БД в свипере перехватывается мягко.
    embedQueue.getPendingCount.mockResolvedValueOnce(0);
    repository.findCandidates.mockRejectedValueOnce(new Error('pg error'));
    expect(await sweeper.sweepOnce()).toBe(0);
  });

  it('onModuleInit, SearchEmbedAutonomyRepository и syncLinkedFileDocuments работают корректно', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ source_id: 'kb-1' }])
      .mockResolvedValue([]);
    const repo = new SearchEmbedAutonomyRepository({ $queryRaw: queryRaw } as never);
    expect(await repo.findCandidates('qwen3', 0)).toEqual([]);
    expect(await repo.findCandidates('qwen3', 1)).toEqual([
      { sourceType: 'kb_page', sourceId: 'kb-1' },
    ]);
    // Ранняя остановка: после заполнения limit=1 на kb_page остальные типы не запрашиваются.
    expect(queryRaw).toHaveBeenCalledTimes(1);

    const applyFileDocs = vi.fn(async () => undefined);
    await syncLinkedFileDocuments(
      new Set(['f1', 'f2', 'f3']),
      { load: vi.fn(async (ids: readonly string[]) => ids.map((id) => ({ id }) as never)) },
      2,
      applyFileDocs,
    );
    expect(applyFileDocs).toHaveBeenCalledTimes(2);

    vi.useFakeTimers();
    const prevEnv = process.env.SEARCH_EMBED_AUTO_BACKFILL_ENABLED;
    try {
      const embedQueue = {
        getPendingCount: vi.fn(async () => 0),
        enqueueSourcesBulk: vi.fn(async (rows: unknown[]) => rows.length),
      };
      const sweeper = new SearchEmbedAutonomySweeper(
        { isAvailable: () => true } as never,
        repo,
        embedQueue as never,
        mockLogger as never,
      );
      process.env.SEARCH_EMBED_AUTO_BACKFILL_ENABLED = '0';
      sweeper.onModuleInit();
      await vi.advanceTimersByTimeAsync(200_000);
      expect(embedQueue.getPendingCount).not.toHaveBeenCalled();

      delete process.env.SEARCH_EMBED_AUTO_BACKFILL_ENABLED;
      queryRaw.mockResolvedValueOnce([{ source_id: 'kb-2' }]);
      sweeper.onModuleInit();
      await vi.advanceTimersByTimeAsync(185_000);
      expect(embedQueue.enqueueSourcesBulk).toHaveBeenCalledOnce();
      sweeper.onModuleDestroy();
    } finally {
      if (prevEnv === undefined) delete process.env.SEARCH_EMBED_AUTO_BACKFILL_ENABLED;
      else process.env.SEARCH_EMBED_AUTO_BACKFILL_ENABLED = prevEnv;
      vi.useRealTimers();
    }
  });
});
