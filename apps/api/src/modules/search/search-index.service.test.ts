import { describe, expect, it, vi } from 'vitest';

import type { SearchSourceProvider } from '../../core/ports/search-source.port.js';
import { SearchIndexService } from './search-index.service.js';

const validDate = new Date('2026-11-10T09:00:00.000Z');

const sourceRow = (overrides: Record<string, unknown> = {}) =>
  ({
    type: 'task',
    id: '11111111-1111-4111-8111-111111111111',
    title: 'Согласовать смету',
    body: 'тело',
    keywords: 'ПП-1',
    payload: { number: 1 },
    authorId: null,
    participantIds: [],
    aclKind: 'task',
    confidential: false,
    registered: true,
    sourceCreatedAt: validDate,
    sourceUpdatedAt: validDate,
    ...overrides,
  }) as never;

const serviceWith = (provider: Partial<SearchSourceProvider> | null) => {
  const repository = { apply: vi.fn().mockResolvedValue(undefined), remove: vi.fn() };
  const registry = { get: () => provider };
  const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };
  const service = new SearchIndexService(repository as never, registry as never, logger as never);
  return { repository, logger, service };
};

/**
 * Индексатор проекции (#952): C0-чистка и обрезка до записи, tombstone с
 * версией (не стирает более новую строку), бэкфилл не крутится вечно на
 * провайдере с неподвижным курсором.
 */
describe('индексатор поисковой проекции (#952)', () => {
  it('indexIds чистит текст, обрезает и передаёт tombstone с версией', async () => {
    const provider = {
      load: vi
        .fn()
        .mockResolvedValue([
          sourceRow({ title: 'т'.repeat(600), body: `тело\u0001 ${'б'.repeat(5000)}` }),
          { type: 'task', id: 'b', deleted: true, sourceUpdatedAt: validDate },
        ]),
    } as unknown as SearchSourceProvider;
    const { repository, service } = serviceWith(provider);

    await service.indexIds('task', ['a', 'b']);

    const rows = repository.apply.mock.calls[0]?.[0] as { title: string; body: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.title).toHaveLength(500);
    expect(rows[0]!.body).toHaveLength(4000);
    expect(rows[0]!.body.includes('\u0001')).toBe(false);
    expect(repository.remove).toHaveBeenCalledWith('task', 'b', validDate);
  });

  it('indexIds дописывает суффиксные сегменты email/логина из body и кастомных атрибутов в keywords без потери существующих (#1801)', async () => {
    const provider = {
      load: vi.fn().mockResolvedValue([
        sourceRow({
          title: 'Доступ сотрудника',
          body: 'Ваша почта: a.puzikov@passatproekt.by и логин i.ivanov',
          keywords: 'ПП-1 50-23/37.1 https://sub.nodus.by/docs o.sidorov@example.by',
        }),
      ]),
    } as unknown as SearchSourceProvider;
    const { repository, service } = serviceWith(provider);

    await service.indexIds('task', ['a']);

    const rows = repository.apply.mock.calls[0]?.[0] as { keywords: string }[];
    expect(rows[0]?.keywords).toBe(
      'ПП-1 50-23/37.1 https://sub.nodus.by/docs o.sidorov@example.by puzikov passatproekt.by ivanov nodus.by sidorov example.by',
    );
  });

  it('индексация несуществующего типа — no-op', async () => {
    const { repository, service } = serviceWith(null);
    await service.indexIds('task', ['a']);
    expect(repository.apply).not.toHaveBeenCalled();
  });

  it('бэкфилл: пачки до конца, пустая страница с курсором — защита от цикла', async () => {
    const scan = vi
      .fn()
      .mockResolvedValueOnce({ rows: [sourceRow()], next: { sourceUpdatedAt: validDate, id: 'a' } })
      .mockResolvedValueOnce({ rows: [], next: { sourceUpdatedAt: validDate, id: 'a' } });
    const provider = { scan } as unknown as SearchSourceProvider;
    const { repository, service } = serviceWith(provider);

    const processed = await service.scan('task');

    expect(processed).toBe(1);
    expect(scan).toHaveBeenCalledTimes(2);
    expect(scan).toHaveBeenNthCalledWith(1, null, 500);
    expect(repository.apply).toHaveBeenCalledTimes(2);
    expect(repository.apply).toHaveBeenNthCalledWith(2, []);
  });

  it('бэкфилл отсутствующего провайдера — 0', async () => {
    const { service } = serviceWith(null);
    expect(await service.scan('task')).toBe(0);
  });

  it('removeIds удаляет строки проекции без обращения к провайдеру (#101)', async () => {
    const { repository, service } = serviceWith(null);
    await service.removeIds('employee', ['u1', 'u1', 'u2']);
    expect(repository.remove).toHaveBeenCalledTimes(2);
    expect(repository.remove).toHaveBeenCalledWith('employee', 'u1', expect.any(Date));
    expect(repository.remove).toHaveBeenCalledWith('employee', 'u2', expect.any(Date));
  });

  it('синхронизирует search_chunks: ставит в очередь живые и сносит tombstone/confidential/архив БЗ (#1251)', async () => {
    const provider = {
      load: vi.fn().mockResolvedValue([
        sourceRow({ id: '11111111-1111-4111-8111-111111111111', confidential: false }),
        sourceRow({ id: '22222222-2222-4222-8222-222222222222', confidential: true }),
        {
          type: 'task',
          id: '33333333-3333-4333-8333-333333333333',
          deleted: true,
          sourceUpdatedAt: validDate,
        },
      ]),
    } as unknown as SearchSourceProvider;
    const repository = {
      apply: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
      removeBySpace: vi.fn().mockResolvedValue(['44444444-4444-4444-8444-444444444444']),
    };
    const chunksRepo = {
      deleteBySource: vi.fn().mockResolvedValue(1),
      deleteBySources: vi.fn().mockResolvedValue(3),
      deleteBySpace: vi.fn().mockResolvedValue(3),
      deleteByFileIds: vi.fn().mockResolvedValue(2),
      deleteStaleAttachmentChunks: vi.fn().mockResolvedValue(0),
    };
    const embedQueue = { enqueueSource: vi.fn().mockResolvedValue(true) };
    const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const service = new SearchIndexService(
      repository as never,
      { get: () => provider } as never,
      logger as never,
      chunksRepo as never,
      embedQueue as never,
    );

    await service.indexIds('task', ['1', '2', '3']);
    expect(chunksRepo.deleteStaleAttachmentChunks).toHaveBeenCalledWith(
      'task',
      '11111111-1111-4111-8111-111111111111',
      [],
    );
    expect(embedQueue.enqueueSource).toHaveBeenCalledWith(
      'task',
      '11111111-1111-4111-8111-111111111111',
      1,
    );
    expect(chunksRepo.deleteBySources).toHaveBeenCalledWith('task', [
      '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333',
    ]);

    await service.removeBySpace('space-1');
    expect(repository.removeBySpace).toHaveBeenCalledWith('space-1');
    expect(chunksRepo.deleteBySources).toHaveBeenCalledWith('kb_page', [
      '44444444-4444-4444-8444-444444444444',
    ]);
    expect(repository.removeBySpace.mock.invocationCallOrder[0]).toBeLessThan(
      chunksRepo.deleteBySources.mock.invocationCallOrder.at(-1)!,
    );

    await service.removeByFileIds(['f-1']);
    expect(chunksRepo.deleteByFileIds).toHaveBeenCalledWith(['f-1']);

    // Полный скан ставит задачи с низким приоритетом backfill (10).
    const scanProvider = {
      scan: vi.fn().mockResolvedValueOnce({ rows: [sourceRow()], next: null }),
    } as unknown as SearchSourceProvider;
    const scanService = new SearchIndexService(
      repository as never,
      { get: () => scanProvider } as never,
      logger as never,
      chunksRepo as never,
      embedQueue as never,
    );
    await scanService.scan('task');
    expect(embedQueue.enqueueSource).toHaveBeenLastCalledWith(
      'task',
      '11111111-1111-4111-8111-111111111111',
      10,
    );
  });
});
