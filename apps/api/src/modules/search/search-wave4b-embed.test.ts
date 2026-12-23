import { CORRESPONDENCE_EVENTS, KB_EVENTS, TASK_EVENTS, type DomainEvent } from '@nodus/contracts';
import type { PinoLogger } from 'nestjs-pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const bullMocks = vi.hoisted(() => {
  const queueAdd = vi.fn(async () => ({ id: 'job-1' }));
  const queueGetJob = vi.fn(async () => undefined);
  const queueClose = vi.fn(async () => undefined);
  const queueOn = vi.fn();
  const redisDisconnect = vi.fn();
  const connectionState = { status: 'ready' };
  const createRedisClient = vi.fn(() => ({
    get status() {
      return connectionState.status;
    },
    disconnect: redisDisconnect,
  }));
  return {
    queueAdd,
    queueGetJob,
    queueClose,
    queueOn,
    redisDisconnect,
    connectionState,
    createRedisClient,
  };
});

vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    add = bullMocks.queueAdd;
    getJob = bullMocks.queueGetJob;
    close = bullMocks.queueClose;
    on = bullMocks.queueOn;
  },
}));
vi.mock('../../core/redis/redis-connection.js', () => ({
  createRedisClient: bullMocks.createRedisClient,
}));

import type { EmbeddingProvider } from '../../core/ports/embedding-provider.port.js';
import type { FileTextReader } from '../../core/ports/file-text-reader.port.js';
import type { SearchSourceRow } from '../../core/ports/search-source.port.js';
import { SearchEmbedQueue } from './chunks/search-embed.queue.js';
import { SearchEmbedService } from './chunks/search-embed.service.js';
import { SearchIndexRunner } from './search-index.handlers.js';

const NOW = new Date('2026-12-21T10:00:00.000Z');
const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const MSG_A = '22222222-2222-4222-8222-222222222222';
const CONV_ID = '55555555-5555-4555-8555-555555555555';
const FILE_ID = '66666666-6666-4666-8666-666666666666';
const PAGE_ID = '77777777-7777-4777-8777-777777777777';

/** Создаёт базовую строку источника поиска для проверок индексации и эмбеддинга. */
const makeRow = (over: Partial<SearchSourceRow> = {}): SearchSourceRow => ({
  type: 'kb_page',
  id: PAGE_ID,
  title: 'Регламент',
  body: 'Текст статьи',
  keywords: '',
  projectId: PROJECT_ID,
  spaceId: '88888888-8888-4888-8888-888888888888',
  conversationId: null,
  counterpartyId: null,
  authorId: null,
  participantIds: [],
  attachmentFileIds: [],
  confidential: false,
  registered: true,
  aclKind: 'kb',
  payload: {},
  sourceCreatedAt: NOW,
  sourceUpdatedAt: NOW,
  ...over,
});

describe('Search Wave 4B embed & runner hardening (#1709)', () => {
  describe('SearchIndexRunner', () => {
    const makeRunner = () => {
      const index = {
        indexIds: vi.fn(async () => undefined),
        indexMessagesByTask: vi.fn(async () => undefined),
        indexMessagesByLetter: vi.fn(async () => undefined),
        removeByFileIds: vi.fn(async () => undefined),
        indexBySpace: vi.fn(async () => undefined),
      };
      return { index, runner: new SearchIndexRunner(index as never) };
    };
    const ev = (type: string, payload: Record<string, unknown>) =>
      ({ type, payload }) as unknown as DomainEvent<Record<string, unknown>>;

    it('TASK_EVENTS.UPDATED (fields: [projectId]) и LETTER_UPDATED (changes: [projectId])', async () => {
      const t = makeRunner();
      await t.runner.run(ev(TASK_EVENTS.UPDATED, { taskId: 't-1', fields: ['projectId'] }));
      expect(t.index.indexIds).toHaveBeenCalledWith('task', ['t-1']);
      expect(t.index.indexMessagesByTask).toHaveBeenCalledWith('t-1');

      const l = makeRunner();
      await l.runner.run(
        ev(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
          letterId: 'l-1',
          changes: [{ field: 'projectId', from: null, to: PROJECT_ID }],
          fileIds: [FILE_ID],
        }),
      );
      expect(l.index.indexIds).toHaveBeenCalledWith('letter', ['l-1']);
      expect(l.index.removeByFileIds).toHaveBeenCalledWith([FILE_ID]);
      expect(l.index.indexMessagesByLetter).toHaveBeenCalledWith('l-1');
    });

    it('KB_EVENTS.SPACE_UPDATED пропускает name/icon и запускает при archivedAt и отсутствии fields', async () => {
      const cosmetic = makeRunner();
      await cosmetic.runner.run(
        ev(KB_EVENTS.SPACE_UPDATED, { spaceId: 's-1', fields: ['name', 'icon'] }),
      );
      expect(cosmetic.index.indexBySpace).not.toHaveBeenCalled();

      const archived = makeRunner();
      await archived.runner.run(
        ev(KB_EVENTS.SPACE_UPDATED, { spaceId: 's-1', fields: ['archivedAt'] }),
      );
      expect(archived.index.indexBySpace).toHaveBeenCalledWith('s-1');

      const noFields = makeRunner();
      await noFields.runner.run(ev(KB_EVENTS.SPACE_UPDATED, { spaceId: 's-1' }));
      expect(noFields.index.indexBySpace).toHaveBeenCalledWith('s-1');
    });
  });

  describe('SearchEmbedQueue', () => {
    beforeEach(() => {
      process.env.REDIS_URL = 'redis://localhost:6379';
      bullMocks.connectionState.status = 'ready';
      bullMocks.queueAdd.mockReset().mockResolvedValue({ id: 'job-1' });
      bullMocks.queueGetJob.mockReset().mockResolvedValue(undefined);
    });

    it('enqueueSourcesBulk дедуплицирует и fail-fast при connection.status !== ready', async () => {
      const logger = { setContext: vi.fn(), warn: vi.fn(), info: vi.fn() };
      const queue = new SearchEmbedQueue({ isAvailable: () => true } as never, logger as never);

      expect(
        await queue.enqueueSourcesBulk([
          { sourceType: 'task', sourceId: 't-1' },
          { sourceType: 'task', sourceId: 't-1' },
          { sourceType: 'kb_page', sourceId: 'p-1' },
        ]),
      ).toBe(2);
      expect(bullMocks.queueAdd).toHaveBeenCalledTimes(2);

      bullMocks.queueGetJob.mockClear();
      bullMocks.queueAdd.mockClear();
      bullMocks.connectionState.status = 'reconnecting';
      expect(await queue.enqueueSourcesBulk([{ sourceType: 'task', sourceId: 't-2' }])).toBe(0);
      expect(bullMocks.queueGetJob).not.toHaveBeenCalled();
      expect(bullMocks.queueAdd).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      await queue.onModuleDestroy();
    });
  });

  describe('SearchEmbedService.processSource', () => {
    const makeEmbedService = (
      loadFn: ReturnType<typeof vi.fn>,
      readyPagesFn: FileTextReader['readyPages'] = vi.fn(async () => []),
    ) => {
      const chunksRepo = {
        findSignaturesBySource: vi.fn(async () => []),
        syncSourceChunks: vi.fn(async () => ({ inserted: 1, skippedConfidential: 0 })),
        deleteBySource: vi.fn(async () => 2),
        deleteByConversation: vi.fn(async () => 3),
        deleteMessageTextByMessageIds: vi.fn(async () => 1),
        deleteByFileIds: vi.fn(async () => 1),
      };
      const embeddings: EmbeddingProvider = {
        isAvailable: vi.fn(() => true),
        modelName: vi.fn(() => 'Qwen3-Embedding-4B-Q4_K_M'),
        dimensions: vi.fn(() => 2),
        embedDocuments: vi.fn(async (texts) => texts.map(() => [0.6, 0.8])),
        embedQuery: vi.fn(async () => [0.6, 0.8]),
      };
      const fileTexts: FileTextReader = {
        excerpts: vi.fn(async () => []),
        readyPages: readyPagesFn,
      };
      const logger = {
        setContext: vi.fn(),
        debug: vi.fn(),
        warn: vi.fn(),
      } as unknown as PinoLogger;
      const service = new SearchEmbedService(
        { get: vi.fn(() => ({ load: loadFn })) } as never,
        chunksRepo as never,
        embeddings,
        logger,
        fileTexts,
      );
      return { service, chunksRepo, embeddings };
    };

    it('при aiExcluded: true сносит чанки и при гонке после GPU не пишет в БД', async () => {
      const excluded = makeEmbedService(vi.fn(async () => [makeRow({ aiExcluded: true })]));
      expect(await excluded.service.processSource('kb_page', PAGE_ID)).toEqual({
        status: 'deleted',
        embedded: 0,
        skipped: 0,
        deleted: 2,
      });
      expect(excluded.embeddings.embedDocuments).not.toHaveBeenCalled();

      const openMsg = makeRow({
        type: 'message',
        id: MSG_A,
        conversationId: CONV_ID,
        attachmentFileIds: [FILE_ID],
      });
      const race = makeEmbedService(
        vi
          .fn()
          .mockResolvedValueOnce([openMsg])
          .mockResolvedValueOnce([{ ...openMsg, aiExcluded: true }]),
        vi.fn(async () => [
          {
            fileId: FILE_ID,
            fileName: 'd.pdf',
            kind: 'pdf',
            totalPages: 1,
            pages: [{ page: 1, text: 'Текст проектной документации для векторов' }],
          },
        ]),
      );
      expect(await race.service.processSource('message', MSG_A)).toEqual({
        status: 'deleted',
        embedded: 0,
        skipped: 0,
        deleted: 5,
      });
      expect(race.chunksRepo.deleteByConversation).toHaveBeenCalledWith(CONV_ID);
      expect(race.chunksRepo.syncSourceChunks).not.toHaveBeenCalled();
    });

    it('пост-GPU проверка fileTexts.readyPages при пропаже файла вызывает deleteByFileIds', async () => {
      const docWithFile = makeRow({
        title: '',
        body: '',
        chunkMarkdown: '',
        attachmentFileIds: [FILE_ID],
      });
      const readyPagesFn = vi
        .fn()
        .mockResolvedValueOnce([
          {
            fileId: FILE_ID,
            fileName: 's.pdf',
            kind: 'pdf',
            totalPages: 1,
            pages: [{ page: 1, text: 'Текст проектной документации для векторов' }],
          },
        ])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      const { service, chunksRepo } = makeEmbedService(
        vi.fn(async () => [docWithFile]),
        readyPagesFn,
      );
      const res = await service.processSource('kb_page', PAGE_ID);
      expect(chunksRepo.deleteByFileIds).toHaveBeenCalledWith([FILE_ID]);
      expect(chunksRepo.syncSourceChunks).not.toHaveBeenCalled();
      expect(res.status).toBe('unchanged');
    });
  });
});
