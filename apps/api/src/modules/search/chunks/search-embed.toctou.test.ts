import { describe, expect, it, vi } from 'vitest';

import type { SearchSourceRow } from '../../../core/ports/search-source.port.js';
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
});
