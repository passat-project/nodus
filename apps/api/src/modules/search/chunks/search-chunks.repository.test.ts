import { describe, expect, it, vi } from 'vitest';

import { SearchChunksRepository } from './search-chunks.repository.js';

describe('SearchChunksRepository (#1251)', () => {
  it('читает сигнатуры, синхронизирует upsert+delete в транзакции и выполняет каскадные удаления', async () => {
    const tx = {
      $executeRaw: vi.fn(async () => 1),
      $executeRawUnsafe: vi.fn(async () => 0),
      $queryRaw: vi.fn(async () => []),
    };
    const prisma = {
      $queryRaw: vi.fn(async () => [
        {
          id: 'c-1',
          file_id: null,
          chunk_index: 0,
          content_sha256: `${'a'.repeat(64)}  `,
          embedding_model: 'Qwen3-Embedding-4B-Q4_K_M',
        },
      ]),
      $executeRaw: vi.fn(async () => 2),
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    };

    const repo = new SearchChunksRepository(prisma as never);

    const sigs = await repo.findSignaturesBySource(
      'kb_page',
      '11111111-1111-4111-8111-111111111111',
    );
    expect(sigs[0]?.contentSha256).toBe('a'.repeat(64));

    await repo.syncSourceChunks([], []);
    expect(prisma.$transaction).not.toHaveBeenCalled();

    await repo.syncSourceChunks(
      [
        {
          sourceType: 'kb_page',
          sourceId: '11111111-1111-4111-8111-111111111111',
          fileId: null,
          chunkIndex: 0,
          page: null,
          headingSlug: 'intro',
          headingPath: null,
          contextPrefix: '[БЗ]',
          content: 'Текст',
          embeddingInput: '[БЗ]\nТекст',
          contentSha256: 'b'.repeat(64),
          embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
          embedding: [0.6, 0.8],
        },
      ],
      ['stale-id'],
    );
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);

    expect(await repo.deleteBySource('letter', '11111111-1111-4111-8111-111111111111')).toBe(2);
    expect(await repo.deleteByFileIds([])).toBe(0);
    expect(await repo.deleteByFileIds(['f-1', 'f-1'])).toBe(2);
    expect(
      await repo.deleteStaleAttachmentChunks('letter', '11111111-1111-4111-8111-111111111111', []),
    ).toBe(2);
    expect(
      await repo.deleteStaleAttachmentChunks('letter', '11111111-1111-4111-8111-111111111111', [
        'f-1',
      ]),
    ).toBe(2);
    expect(await repo.deleteBySpace('space-1')).toBe(2);
  });

  it('searchKbChunksByVector выставляет set_config (iterative_scan/ef_search) и устойчив к NaN', async () => {
    const tx = {
      $executeRaw: vi.fn(async () => 0),
      $queryRaw: vi.fn(async () => [
        {
          page_id: 'p-1',
          space_id: 's-1',
          title: 'Регламент',
          heading_slug: 'glava-1',
          heading_path: 'Глава 1',
          context_prefix: '[БЗ]',
          content: 'Содержимое главы',
          similarity: 0.92,
        },
      ]),
    };
    const prisma = {
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    };

    const repo = new SearchChunksRepository(prisma as never);
    expect(await repo.searchKbChunksByVector({ queryVector: [1, 0], spaceIds: [] })).toEqual([]);

    const hits = await repo.searchKbChunksByVector({
      queryVector: [1, 0],
      spaceIds: ['s-1'],
      embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
      limit: Number.NaN,
      efSearch: Number.POSITIVE_INFINITY,
    });
    // 4 параметризованных вызова `SELECT set_config(...)` (timeout, iterative_scan, max_scan_tuples, ef_search).
    expect(tx.$executeRaw).toHaveBeenCalledTimes(4);
    expect(hits).toEqual([
      {
        pageId: 'p-1',
        spaceId: 's-1',
        title: 'Регламент',
        headingSlug: 'glava-1',
        headingPath: 'Глава 1',
        contextPrefix: '[БЗ]',
        content: 'Содержимое главы',
        similarity: 0.92,
      },
    ]);
  });
});
