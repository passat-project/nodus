import { describe, expect, it, vi } from 'vitest';
import type { PinoLogger } from 'nestjs-pino';

import type { EmbeddingProvider } from '../../../core/ports/embedding-provider.port.js';
import type { FileTextReader } from '../../../core/ports/file-text-reader.port.js';
import type { KbSemanticChunkHit } from '../../../core/ports/kb-semantic-reader.port.js';
import type {
  SearchSourceDocument,
  SearchSourceRow,
} from '../../../core/ports/search-source.port.js';
import { computeChunkSha256 } from './search-chunker.js';
import type { SearchChunksRepository, SearchChunkSignature } from './search-chunks.repository.js';
import { SearchEmbedService } from './search-embed.service.js';

const NOW = new Date('2026-12-05T12:00:00.000Z');
const PAGE_ID = '11111111-1111-4111-8111-111111111111';
const SPACE_ID = '22222222-2222-4222-8222-222222222222';
const LETTER_ID = '33333333-3333-4333-8333-333333333333';

function makeKbDoc(markdown: string): SearchSourceRow {
  return {
    type: 'kb_page',
    id: PAGE_ID,
    title: 'Регламент ПБ',
    body: markdown,
    chunkMarkdown: markdown,
    keywords: '',
    projectId: null,
    spaceId: SPACE_ID,
    conversationId: null,
    counterpartyId: null,
    authorId: null,
    participantIds: [],
    attachmentFileIds: [],
    confidential: false,
    registered: true,
    aclKind: 'kb',
    payload: { pathLabel: 'Справочник' },
    sourceCreatedAt: NOW,
    sourceUpdatedAt: NOW,
  };
}

function setup(opts: {
  doc?: SearchSourceDocument | null;
  loadMock?: ReturnType<typeof vi.fn>;
  signatures?: SearchChunkSignature[];
  available?: boolean;
  model?: string;
  readyPages?: Awaited<ReturnType<NonNullable<FileTextReader['readyPages']>>>;
}) {
  const provider = {
    load: opts.loadMock ?? vi.fn(async () => (opts.doc ? [opts.doc] : [])),
  };
  const registry = {
    get: vi.fn(() => provider),
  };
  const chunksRepo = {
    findSignaturesBySource: vi.fn(async () => opts.signatures ?? []),
    syncSourceChunks: vi.fn<(upserts: unknown[], deleteIds: string[]) => Promise<void>>(
      async () => undefined,
    ),
    deleteBySource: vi.fn(async () => 2),
    searchKbChunksByVector: vi.fn(async (): Promise<KbSemanticChunkHit[]> => []),
  };
  const embeddings: EmbeddingProvider = {
    isAvailable: vi.fn(() => opts.available ?? true),
    modelName: vi.fn(() => opts.model ?? 'Qwen3-Embedding-4B-Q4_K_M'),
    dimensions: vi.fn(() => 1024),
    embedDocuments: vi.fn(async (texts: readonly string[]) => texts.map((_, idx) => [idx + 1, 0])),
    embedQuery: vi.fn(async () => [1, 0]),
  };
  const fileTexts: FileTextReader = {
    excerpts: vi.fn(async () => []),
    readyPages: vi.fn(async () => opts.readyPages ?? []),
  };
  const logger = {
    setContext: vi.fn(),
    debug: vi.fn(),
  } as unknown as PinoLogger;

  const service = new SearchEmbedService(
    registry as never,
    chunksRepo as unknown as SearchChunksRepository,
    embeddings,
    logger,
    fileTexts,
  );
  return { service, chunksRepo, embeddings, fileTexts };
}

describe('SearchEmbedService (#1251): инкрементальный пересчёт и ADR-0050', () => {
  it('не пересчитывает неизменившийся чанк и пересчитывает только изменённую главу (и удаляет лишнюю)', async () => {
    const md = [
      '## Глава 1',
      'Стабильный текст первой главы регламента по ГОСТ 21.1101.',
      '',
      '## Глава 2',
      'Обновлённый текст второй главы с новыми требованиями пожарной безопасности.',
    ].join('\n');
    const unchangedSha = computeChunkSha256(
      '[БЗ · Справочник → Регламент ПБ → Глава 1]',
      'Глава 1\nСтабильный текст первой главы регламента по ГОСТ 21.1101.',
    );

    const { service, chunksRepo, embeddings } = setup({
      doc: makeKbDoc(md),
      signatures: [
        {
          id: 'chunk-0',
          fileId: null,
          chunkIndex: 0,
          contentSha256: unchangedSha,
          embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
        },
        {
          id: 'chunk-1',
          fileId: null,
          chunkIndex: 1,
          contentSha256: '0'.repeat(64),
          embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
        },
        {
          id: 'chunk-stale',
          fileId: null,
          chunkIndex: 2,
          contentSha256: 'f'.repeat(64),
          embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
        },
      ],
    });

    const res = await service.processSource('kb_page', PAGE_ID);
    expect(res).toEqual({ status: 'updated', embedded: 1, skipped: 1, deleted: 1 });
    // В модель уехала ТОЛЬКО Глава 2, неизменившаяся Глава 1 пропущена!
    expect(embeddings.embedDocuments).toHaveBeenCalledTimes(1);
    const embeddedInputs = (embeddings.embedDocuments as ReturnType<typeof vi.fn>).mock
      .calls[0]![0];
    expect(embeddedInputs).toHaveLength(1);
    expect(embeddedInputs[0]).toContain('Обновлённый текст второй главы');
    expect(chunksRepo.syncSourceChunks).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ chunkIndex: 1 })]),
      ['chunk-stale'],
    );
  });

  it('возвращает unchanged без обращения к EmbeddingProvider, если все чанки и модель совпадают', async () => {
    const md = '## Глава 1\nНеизменный текст главы для проверки кэша чанков.';
    const sha = computeChunkSha256(
      '[БЗ · Справочник → Регламент ПБ → Глава 1]',
      'Глава 1\nНеизменный текст главы для проверки кэша чанков.',
    );

    const { service, chunksRepo, embeddings } = setup({
      doc: makeKbDoc(md),
      signatures: [
        {
          id: 'chunk-0',
          fileId: null,
          chunkIndex: 0,
          contentSha256: sha,
          embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
        },
      ],
    });

    const res = await service.processSource('kb_page', PAGE_ID);
    expect(res).toEqual({ status: 'unchanged', embedded: 0, skipped: 1, deleted: 0 });
    expect(embeddings.embedDocuments).not.toHaveBeenCalled();
    expect(chunksRepo.syncSourceChunks).not.toHaveBeenCalled();
  });

  it('пересчитывает чанки при смене embedding_model даже при том же тексте', async () => {
    const md = '## Глава 1\nТекст главы остался прежним, но сменилась модель эмбеддингов.';
    const sha = computeChunkSha256(
      '[БЗ · Справочник → Регламент ПБ → Глава 1]',
      'Глава 1\nТекст главы остался прежним, но сменилась модель эмбеддингов.',
    );

    const { service, embeddings } = setup({
      doc: makeKbDoc(md),
      model: 'Qwen3-Embedding-0.6B-Q8_0',
      signatures: [
        {
          id: 'chunk-0',
          fileId: null,
          chunkIndex: 0,
          contentSha256: sha,
          embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
        },
      ],
    });

    const res = await service.processSource('kb_page', PAGE_ID);
    expect(res).toEqual({ status: 'updated', embedded: 1, skipped: 0, deleted: 0 });
    expect(embeddings.embedDocuments).toHaveBeenCalledTimes(1);
  });

  it('удаляет чанки при tombstone и при confidential=true (ADR-0050), даже если эмбеддер выключен', async () => {
    const tombstone = setup({
      available: false,
      doc: { type: 'letter', id: LETTER_ID, deleted: true, sourceUpdatedAt: NOW },
    });
    expect(await tombstone.service.processSource('letter', LETTER_ID)).toEqual({
      status: 'deleted',
      embedded: 0,
      skipped: 0,
      deleted: 2,
    });
    expect(tombstone.chunksRepo.deleteBySource).toHaveBeenCalledWith('letter', LETTER_ID);

    const confidential = setup({
      available: false,
      doc: {
        ...makeKbDoc('Секретный текст письма'),
        type: 'letter',
        id: LETTER_ID,
        confidential: true,
        aclKind: 'letter',
      },
    });
    expect(await confidential.service.processSource('letter', LETTER_ID)).toEqual({
      status: 'deleted',
      embedded: 0,
      skipped: 0,
      deleted: 2,
    });
    expect(confidential.chunksRepo.deleteBySource).toHaveBeenCalledWith('letter', LETTER_ID);
    expect(confidential.embeddings.embedDocuments).not.toHaveBeenCalled();
  });

  it('searchKbChunks использует embedQuery (с Instruct) и передаёт readableSpaceIds в HNSW-запрос', async () => {
    const { service, embeddings, chunksRepo } = setup({});
    chunksRepo.searchKbChunksByVector.mockResolvedValueOnce([
      {
        pageId: PAGE_ID,
        spaceId: SPACE_ID,
        title: 'Регламент ПБ',
        headingSlug: 'pozharnaya',
        headingPath: 'Пожарная безопасность',
        contextPrefix: '[БЗ · Справочник]',
        content: 'Ширина выхода 1,2 м',
        similarity: 0.91,
      },
    ]);

    const hits = await service.searchKbChunks({
      query: 'требования к эвакуационному выходу',
      readableSpaceIds: [SPACE_ID],
      limit: 10,
    });
    expect(hits).toHaveLength(1);
    expect(embeddings.embedQuery).toHaveBeenCalledWith(
      'требования к эвакуационному выходу',
      expect.any(AbortSignal),
    );
    expect(chunksRepo.searchKbChunksByVector).toHaveBeenCalledWith({
      queryVector: [1, 0],
      spaceIds: [SPACE_ID],
      embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
      limit: 10,
    });
    // Пустой список доступных БЗ не дёргает эмбеддер и БД.
    expect(await service.searchKbChunks({ query: 'тест', readableSpaceIds: [] })).toEqual([]);
  });

  it('TOCTOU (ADR-0050): если документ стал confidential во время embedDocuments, чанки не пишутся и удаляются', async () => {
    const docOpen = makeKbDoc('## Глава\nОбычный текст документа для расчёта эмбеддинга.');
    const docSecret: SearchSourceRow = { ...docOpen, confidential: true };
    const loadMock = vi.fn().mockResolvedValueOnce([docOpen]).mockResolvedValueOnce([docSecret]);
    const { service, chunksRepo } = setup({ loadMock });

    const res = await service.processSource('kb_page', PAGE_ID);
    expect(res).toEqual({ status: 'deleted', embedded: 0, skipped: 0, deleted: 2 });
    expect(chunksRepo.syncSourceChunks).not.toHaveBeenCalled();
    expect(chunksRepo.deleteBySource).toHaveBeenCalledWith('kb_page', PAGE_ID);
  });

  it('TOCTOU: при изменении версии документа во время embedDocuments перезапускает расчёт со свежим снимком', async () => {
    const v1 = makeKbDoc('## Глава\nПервая версия текста статьи для расчёта вектора.');
    const v2: SearchSourceRow = {
      ...makeKbDoc('## Глава\nВторая свежая версия текста статьи после правки.'),
      sourceUpdatedAt: new Date('2026-12-05T12:05:00.000Z'),
    };
    const loadMock = vi
      .fn()
      .mockResolvedValueOnce([v1])
      .mockResolvedValueOnce([v2])
      .mockResolvedValueOnce([v2])
      .mockResolvedValueOnce([v2]);
    const { service, chunksRepo, embeddings } = setup({ loadMock });

    const res = await service.processSource('kb_page', PAGE_ID);
    expect(res.status).toBe('updated');
    expect(embeddings.embedDocuments).toHaveBeenCalledTimes(2);
    expect(chunksRepo.syncSourceChunks).toHaveBeenCalledTimes(1);
    const written = chunksRepo.syncSourceChunks.mock.calls[0]![0] as Array<{ content: string }>;
    expect(written[0]?.content).toContain('Вторая свежая версия');
  });
});
