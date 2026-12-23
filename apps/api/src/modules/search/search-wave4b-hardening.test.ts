import { describe, expect, it, vi } from 'vitest';

import type { SearchSourceProvider, SearchSourceRow } from '../../core/ports/search-source.port.js';
import {
  buildLockNonConfidentialDocsSql,
  classifySkippedChunkBatch,
} from './chunks/search-chunks-chat.sql.js';
import type { SearchChunkUpsertItem } from './chunks/search-chunks.repository.js';
import { SEARCH_EMBED_PRIORITY } from './chunks/search-embed.queue.js';
import { SearchIndexService } from './search-index.service.js';

const NOW = new Date('2026-12-21T10:00:00.000Z');
const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const MSG_A = '22222222-2222-4222-8222-222222222222';
const MSG_B = '33333333-3333-4333-8333-333333333333';
const MSG_C = '44444444-4444-4444-8444-444444444444';
const CONV_ID = '55555555-5555-4555-8555-555555555555';
const FILE_ID = '66666666-6666-4666-8666-666666666666';
const PAGE_ID = '77777777-7777-4777-8777-777777777777';

const makeChunk = (over: Partial<SearchChunkUpsertItem> = {}): SearchChunkUpsertItem => ({
  sourceType: 'message',
  sourceId: MSG_B,
  fileId: null,
  chunkIndex: 0,
  page: null,
  headingSlug: null,
  headingPath: null,
  contextPrefix: '[Чат]',
  content: 'Текст сообщения',
  embeddingInput: '[Чат]\nТекст сообщения',
  contentSha256: 'a'.repeat(64),
  embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
  embedding: [0.5, 0.5],
  clusterMessageIds: [MSG_C, MSG_A, MSG_B],
  conversationId: CONV_ID,
  threadRootId: null,
  ...over,
});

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

describe('Search Wave 4B hardening (#1709)', () => {
  describe('classifySkippedChunkBatch и buildLockNonConfidentialDocsSql', () => {
    it('классифицирует ai_excluded: true у якоря как confidential', () => {
      const res = classifySkippedChunkBatch(
        [makeChunk({ clusterMessageIds: [MSG_B] })],
        [
          {
            source_type: 'message',
            source_id: MSG_B,
            confidential: false,
            ai_excluded: true,
            attachment_file_ids: [],
          },
        ],
      );
      expect(res).toEqual({ confidential: 1, staleAttachments: 0, missing: 0 });
    });

    it('блокирует по не-якорному сообщению из clusterMessageIds (confidential и missing)', () => {
      const chunk = makeChunk({ sourceId: MSG_A, clusterMessageIds: [MSG_A, MSG_B, MSG_C] });
      expect(
        classifySkippedChunkBatch(
          [chunk],
          [
            { source_type: 'message', source_id: MSG_A, confidential: false, ai_excluded: false },
            { source_type: 'message', source_id: MSG_B, confidential: false, ai_excluded: false },
            { source_type: 'message', source_id: MSG_C, confidential: true, ai_excluded: false },
          ],
        ),
      ).toEqual({ confidential: 1, staleAttachments: 0, missing: 0 });

      expect(
        classifySkippedChunkBatch(
          [chunk],
          [
            { source_type: 'message', source_id: MSG_A, confidential: false, ai_excluded: false },
            { source_type: 'message', source_id: MSG_C, confidential: false, ai_excluded: false },
          ],
        ),
      ).toEqual({ confidential: 0, staleAttachments: 0, missing: 1 });
    });

    it('buildLockNonConfidentialDocsSql включает все clusterMessageIds в детерминированном порядке', () => {
      const sql = buildLockNonConfidentialDocsSql([
        makeChunk({ sourceId: MSG_C, clusterMessageIds: [MSG_C, MSG_A, MSG_B, MSG_A] }),
      ]);
      expect(sql?.sql).toContain('FOR SHARE OF d');
      expect(sql?.values).toEqual(['message', MSG_A, 'message', MSG_B, 'message', MSG_C]);
    });
  });

  describe('SearchIndexService', () => {
    const makeIndexService = (
      providers: Partial<Record<string, Partial<SearchSourceProvider>>>,
    ) => {
      const repository = {
        apply: vi.fn(async () => undefined),
        remove: vi.fn(),
        removeBySpace: vi.fn(async () => []),
      };
      const registry = {
        get: vi.fn((type: string) => providers[type] ?? null),
        all: vi.fn(() => Object.values(providers)),
      };
      const chunksRepo = {
        deleteStaleAttachmentChunksBatch: vi.fn(async () => 0),
        deleteStaleAttachmentChunks: vi.fn(async () => 0),
        deleteBySources: vi.fn(async () => 0),
        deleteBySource: vi.fn(async () => 0),
        deleteMessageTextByMessageIds: vi.fn(async () => 0),
        deleteByConversation: vi.fn(async () => 0),
      };
      const embedQueue = {
        enqueueSourcesBulk: vi.fn(async () => 0),
        enqueueSource: vi.fn(async () => true),
        enqueueChatConversationBackfill: vi.fn(async () => true),
      };
      const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };
      const service = new SearchIndexService(
        repository as never,
        registry as never,
        logger as never,
        chunksRepo as never,
        embedQueue as never,
      );
      return { service, repository, chunksRepo, embedQueue };
    };

    it('reindexProjectVisibilityCascade каскадно переиндексирует все дочерние типы проекта', async () => {
      const calls: Array<{ type: string; projectId: string }> = [];
      const mk = (type: string): Partial<SearchSourceProvider> => ({
        forEachByProject: vi.fn(async (projectId, onBatch) => {
          calls.push({ type, projectId });
          await onBatch([makeRow({ type: type as SearchSourceRow['type'], id: PAGE_ID })]);
        }),
      });
      const { service } = makeIndexService({
        project_node: mk('project_node'),
        task: mk('task'),
        letter: mk('letter'),
        kb_page: mk('kb_page'),
        message: mk('message'),
      });
      await service.reindexProjectVisibilityCascade(PROJECT_ID);
      expect(calls).toEqual([
        { type: 'project_node', projectId: PROJECT_ID },
        { type: 'task', projectId: PROJECT_ID },
        { type: 'letter', projectId: PROJECT_ID },
        { type: 'kb_page', projectId: PROJECT_ID },
        { type: 'message', projectId: PROJECT_ID },
      ]);
    });

    it('использует потоковые forEachBySpace, forEachByLetter, forEachByTask и forEachByProject', async () => {
      const kbProvider: Partial<SearchSourceProvider> = {
        forEachBySpace: vi.fn(async (_id, onBatch) => {
          await onBatch([makeRow({ id: MSG_A })]);
          await onBatch([makeRow({ id: MSG_B })]);
        }),
        loadBySpace: vi.fn(),
      };
      const msgProvider: Partial<SearchSourceProvider> = {
        forEachByLetter: vi.fn(async (_id, onBatch) =>
          onBatch([makeRow({ type: 'message', id: MSG_A, conversationId: CONV_ID })]),
        ),
        forEachByTask: vi.fn(async (_id, onBatch) =>
          onBatch([makeRow({ type: 'message', id: MSG_B, conversationId: CONV_ID })]),
        ),
        loadByLetter: vi.fn(),
        loadByTask: vi.fn(),
      };
      const taskProvider: Partial<SearchSourceProvider> = {
        forEachByProject: vi.fn(async (_id, onBatch) =>
          onBatch([makeRow({ type: 'task', id: MSG_C })]),
        ),
        loadByProject: vi.fn(),
      };
      const { service, repository } = makeIndexService({
        kb_page: kbProvider,
        message: msgProvider,
        task: taskProvider,
      });

      await service.indexBySpace('space-1');
      await service.indexMessagesByLetter('letter-1');
      await service.indexMessagesByTask('task-1');
      await service.indexByProject('task', PROJECT_ID);

      expect(kbProvider.forEachBySpace).toHaveBeenCalledWith('space-1', expect.any(Function));
      expect(kbProvider.loadBySpace).not.toHaveBeenCalled();
      expect(msgProvider.forEachByLetter).toHaveBeenCalledWith('letter-1', expect.any(Function));
      expect(msgProvider.loadByLetter).not.toHaveBeenCalled();
      expect(msgProvider.forEachByTask).toHaveBeenCalledWith('task-1', expect.any(Function));
      expect(msgProvider.loadByTask).not.toHaveBeenCalled();
      expect(taskProvider.forEachByProject).toHaveBeenCalledWith(PROJECT_ID, expect.any(Function));
      expect(taskProvider.loadByProject).not.toHaveBeenCalled();
      expect(repository.apply).toHaveBeenCalledTimes(5);
    });

    it('выполняет батчевые deleteStaleAttachmentChunksBatch и enqueueSourcesBulk, пропуская эмбеддинги при aiExcluded: true', async () => {
      const openTask = makeRow({
        type: 'task',
        id: MSG_A,
        attachmentFileIds: [FILE_ID],
        aiExcluded: false,
      });
      const excludedPage = makeRow({ type: 'kb_page', id: MSG_B, aiExcluded: true });
      const excludedMsg = makeRow({
        type: 'message',
        id: MSG_C,
        conversationId: CONV_ID,
        aiExcluded: true,
      });
      const { service, repository, chunksRepo, embedQueue } = makeIndexService({
        task: { load: vi.fn(async () => [openTask, excludedPage, excludedMsg]) },
      });

      await service.indexIds('task', [MSG_A, MSG_B, MSG_C]);

      expect(repository.apply).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ id: MSG_A }),
          expect.objectContaining({ id: MSG_B, aiExcluded: true }),
          expect.objectContaining({ id: MSG_C, aiExcluded: true }),
        ]),
      );
      expect(chunksRepo.deleteStaleAttachmentChunksBatch).toHaveBeenCalledWith([
        { sourceType: 'task', sourceId: MSG_A, activeFileIds: [FILE_ID] },
      ]);
      expect(chunksRepo.deleteStaleAttachmentChunks).not.toHaveBeenCalled();
      expect(embedQueue.enqueueSourcesBulk).toHaveBeenCalledWith(
        [{ sourceType: 'task', sourceId: MSG_A }],
        SEARCH_EMBED_PRIORITY.fresh,
      );
      expect(embedQueue.enqueueSource).not.toHaveBeenCalled();
      expect(chunksRepo.deleteBySources).toHaveBeenCalledWith('kb_page', [MSG_B]);
      expect(chunksRepo.deleteByConversation).toHaveBeenCalledWith(CONV_ID);
    });
  });
});
