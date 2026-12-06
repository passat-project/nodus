import { describe, expect, it, vi } from 'vitest';

import type { SearchSourceRow } from '../../../core/ports/search-source.port.js';
import { SearchChunkProjectionLagError } from './search-chunks.repository.js';
import { SearchEmbedService } from './search-embed.service.js';

const PAGE_ID = '11111111-1111-4111-8111-111111111111';
const SPACE_ID = '22222222-2222-4222-8222-222222222222';

function makeDoc(ts: string): SearchSourceRow {
  return {
    type: 'kb_page',
    id: PAGE_ID,
    title: 'Регламент',
    body: 'Текст статьи базы знаний достаточной длины для чанкера.',
    keywords: '',
    projectId: null,
    spaceId: SPACE_ID,
    conversationId: null,
    counterpartyId: null,
    authorId: null,
    participantIds: [],
    attachmentFileIds: [],
    chunkMarkdown: '## Раздел\nТекст статьи базы знаний достаточной длины для чанкера.',
    confidential: false,
    registered: true,
    aclKind: 'kb',
    payload: {},
    sourceCreatedAt: new Date('2026-12-01T00:00:00Z'),
    sourceUpdatedAt: new Date(ts),
  };
}

describe('SearchEmbedService TOCTOU vectorCache и проброс ошибки (#1264)', () => {
  it('кеширует векторы по contentSha256 при TOCTOU-повторах и бросает ошибку при исчерпании попыток', async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce([makeDoc('2026-12-01T10:00:00Z')])
      .mockResolvedValueOnce([makeDoc('2026-12-01T10:01:00Z')])
      .mockResolvedValueOnce([makeDoc('2026-12-01T10:02:00Z')])
      .mockResolvedValueOnce([makeDoc('2026-12-01T10:03:00Z')])
      .mockResolvedValueOnce([makeDoc('2026-12-01T10:04:00Z')])
      .mockResolvedValueOnce([makeDoc('2026-12-01T10:05:00Z')]);
    const embeddings = {
      isAvailable: () => true,
      modelName: () => 'Qwen3-Embedding-4B-Q4_K_M',
      dimensions: () => 2,
      embedDocuments: vi.fn(async (texts: readonly string[]) => texts.map(() => [0.6, 0.8])),
      embedQuery: vi.fn(async () => [0.6, 0.8]),
    };
    const service = new SearchEmbedService(
      { get: vi.fn(() => ({ load })) } as never,
      {
        findSignaturesBySource: vi.fn(async () => []),
        syncSourceChunks: vi.fn(async () => undefined),
        deleteBySource: vi.fn(async () => 0),
        searchKbChunksByVector: vi.fn(async () => []),
      } as never,
      embeddings as never,
      { setContext: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() } as never,
    );

    await expect(service.processSource('kb_page', PAGE_ID)).rejects.toThrow(
      'Concurrent source update',
    );
    // Текст чанков не менялся: vectorCache переиспользовал вектор, embedDocuments вызван ровно 1 раз.
    expect(embeddings.embedDocuments).toHaveBeenCalledTimes(1);
  });

  it('skippedStaleAttachments НЕ сносит обычную беседу: чистит отвязанный файл или кидает SearchChunkProjectionLagError (#1269)', async () => {
    const fileId = '99999999-9999-4999-8999-999999999999';
    const convId = '77777777-7777-4777-8777-777777777777';
    const msgId = '88888888-8888-4888-8888-888888888888';
    const msgDoc: SearchSourceRow = {
      ...makeDoc('2026-12-01T10:00:00Z'),
      type: 'message',
      id: msgId,
      spaceId: null,
      conversationId: convId,
      aclKind: 'conversation',
      chunkMarkdown: undefined,
      chunkPrimaryText: '',
      attachmentFileIds: [fileId],
    };
    const fileTexts = {
      excerpts: vi.fn(async () => []),
      readyPages: vi.fn(async () => [
        {
          fileId,
          fileName: 'схема.pdf',
          pages: [{ pageNumber: 1, text: 'Текст отвязанного PDF для теста stale attachment.' }],
        },
      ]),
    };
    const makeService = (load: ReturnType<typeof vi.fn>) => {
      const chunksRepo = {
        findSignaturesBySource: vi.fn(async () => []),
        syncSourceChunks: vi.fn().mockResolvedValueOnce({
          inserted: 0,
          skippedConfidential: 0,
          skippedStaleAttachments: 1,
        }),
        deleteBySource: vi.fn(async () => 0),
        deleteByConversation: vi.fn(async () => 5),
        deleteMessageTextByMessageIds: vi.fn(async () => 1),
        deleteStaleAttachmentChunks: vi.fn(async () => 1),
        searchKbChunksByVector: vi.fn(async () => []),
      };
      const service = new SearchEmbedService(
        { get: vi.fn(() => ({ load })) } as never,
        chunksRepo as never,
        {
          isAvailable: () => true,
          modelName: () => 'Qwen3-Embedding-4B-Q4_K_M',
          dimensions: () => 2,
          embedDocuments: vi.fn(async (texts: readonly string[]) => texts.map(() => [0.6, 0.8])),
          embedQuery: vi.fn(async () => [0.6, 0.8]),
        } as never,
        { setContext: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() } as never,
        fileTexts as never,
      );
      return { service, chunksRepo };
    };

    // Кейс А: лаг outbox — файл всё ещё в `attachmentFileIds`, но его нет в `search_documents` → ретрайная ошибка, беседа жива!
    const lag = makeService(vi.fn(async () => [msgDoc]));
    await expect(lag.service.processSource('message', msgId)).rejects.toBeInstanceOf(
      SearchChunkProjectionLagError,
    );
    expect(lag.chunksRepo.deleteByConversation).not.toHaveBeenCalled();
    expect(lag.chunksRepo.deleteBySource).not.toHaveBeenCalled();

    // Кейс Б: файл реально отвязали в момент записи → чистим только `deleteStaleAttachmentChunks` и ретраим!
    const msgWithoutFile: SearchSourceRow = { ...msgDoc, attachmentFileIds: [] };
    const detached = makeService(
      vi
        .fn()
        .mockResolvedValueOnce([msgDoc])
        .mockResolvedValueOnce([msgDoc])
        .mockResolvedValueOnce([msgWithoutFile])
        .mockResolvedValueOnce([msgWithoutFile]),
    );
    const res = await detached.service.processSource('message', msgId);
    expect(res.status).toBe('unchanged');
    expect(detached.chunksRepo.deleteStaleAttachmentChunks).toHaveBeenCalledWith(
      'message',
      msgId,
      [],
    );
    expect(detached.chunksRepo.deleteByConversation).not.toHaveBeenCalled();
  });
});
