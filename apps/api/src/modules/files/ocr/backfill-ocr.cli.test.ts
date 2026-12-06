import { describe, expect, it, vi } from 'vitest';

import { runOcrBackfill } from './backfill-ocr.cli.js';

describe('backfill-ocr.cli (#1264)', () => {
  it('объединяет источники в единый SQL с курсором, вешает pool.on(error), закрывает PG до BullMQ и печатает lastFileId', async () => {
    const queries: string[] = [];
    const paramsList: unknown[][] = [];
    const lifecycle: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const pool = {
      on: vi.fn((event: string) => {
        lifecycle.push(`pool.on:${event}`);
      }),
      query: vi.fn(async (sql: string, params: unknown[]) => {
        queries.push(sql);
        paramsList.push(params);
        lifecycle.push('pool.query');
        return {
          rows: [
            {
              file_id: '11111111-1111-4111-8111-111111111111',
              version: 1,
              name: 'scan.pdf',
              mime: 'application/pdf',
              size: 1024,
              source_kind: 'letter',
            },
            {
              file_id: '22222222-2222-4222-8222-222222222222',
              version: 2,
              name: 'manual.docx',
              mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              size: 2048,
              source_kind: 'document',
            },
            {
              file_id: '33333333-3333-4333-8333-333333333333',
              version: 1,
              name: 'photo.png',
              mime: 'image/png',
              size: 512,
              source_kind: 'chat_doc',
            },
          ],
        };
      }),
      end: vi.fn(async () => {
        lifecycle.push('pool.end');
      }),
    };
    const failedJob = {
      getState: vi.fn(async () => 'failed'),
      remove: vi.fn(async () => undefined),
    };
    const queue = {
      getJob: vi
        .fn()
        .mockResolvedValueOnce(failedJob)
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined),
      add: vi.fn(async () => {
        lifecycle.push('queue.add');
      }),
      close: vi.fn(async () => undefined),
    };
    const closeQueue = vi.fn(async () => {
      lifecycle.push('queue.close');
    });

    try {
      const res = await runOcrBackfill(
        [
          '--include-chat',
          '--include-kb',
          '--limit=10',
          '--delay-ms=0',
          '--after-id=00000000-0000-4000-8000-000000000001',
        ],
        {
          env: { DATABASE_URL: 'postgres://local', REDIS_URL: 'redis://local' },
          createPool: () => pool as never,
          createQueue: () => {
            lifecycle.push('createQueue');
            return { queue: queue as never, close: closeQueue };
          },
        },
      );

      expect(res).toEqual({
        candidates: 3,
        eligible: 3,
        enqueued: 3,
        lastFileId: '33333333-3333-4333-8333-333333333333',
      });
      // Все 3 источника объединены в ЕДИНЫЙ SQL с UNION ALL и монотонной сортировкой по file_id.
      expect(queries).toHaveLength(1);
      expect(queries[0]).toContain("la.role NOT IN ('source', 'body')");
      expect(queries[0]).toContain('la.inline = false');
      expect(queries[0]).toContain('FROM kb_page_files');
      expect(queries[0]).toContain('t_chat.confidential = false');
      expect(queries[0]).toContain('UNION ALL');
      expect(queries[0]).toContain('ORDER BY u.file_id ASC, u.source_rank ASC');
      expect(paramsList[0]?.[1]).toBe('00000000-0000-4000-8000-000000000001');

      // Пул PG подписывается на `error` и закрывается ДО создания очереди BullMQ.
      expect(pool.on).toHaveBeenCalledWith('error', expect.any(Function));
      expect(lifecycle.indexOf('pool.end')).toBeGreaterThan(-1);
      expect(lifecycle.indexOf('pool.end')).toBeLessThan(lifecycle.indexOf('createQueue'));
      expect(lifecycle.indexOf('pool.end')).toBeLessThan(lifecycle.indexOf('queue.add'));

      expect(failedJob.remove).toHaveBeenCalledOnce();
      expect(queue.add).toHaveBeenCalledTimes(3);
      // Картинка, присланная в чат как файл (`chat_doc`), переводится в `chat_image`.
      expect(queue.add).toHaveBeenNthCalledWith(
        3,
        'triage',
        expect.objectContaining({ sourceKind: 'chat_image' }),
        expect.any(Object),
      );
      expect(closeQueue).toHaveBeenCalledOnce();
      expect(pool.end).toHaveBeenCalledOnce();
      // В логе выведен `lastFileId` для продолжения батчами.
      expect(
        logSpy.mock.calls.some((args) =>
          args.some((a) => String(a).includes('33333333-3333-4333-8333-333333333333')),
        ),
      ).toBe(true);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('dry-run не подключается к Redis и ничего не ставит в очередь', async () => {
    const pool = {
      on: vi.fn(),
      query: vi.fn(async () => ({ rows: [] })),
      end: vi.fn(async () => undefined),
    };
    const createQueue = vi.fn();
    const res = await runOcrBackfill(['--dry-run'], {
      env: { DATABASE_URL: 'postgres://local' },
      createPool: () => pool as never,
      createQueue,
    });
    expect(res).toEqual({ candidates: 0, eligible: 0, enqueued: 0, lastFileId: null });
    expect(createQueue).not.toHaveBeenCalled();
  });

  it('пропускает active-задачи и бросает ошибку без DATABASE_URL/REDIS_URL', async () => {
    await expect(runOcrBackfill([], { env: {} })).rejects.toThrow('DATABASE_URL');
    await expect(runOcrBackfill([], { env: { DATABASE_URL: 'postgres://local' } })).rejects.toThrow(
      'REDIS_URL',
    );

    const activeJob = {
      getState: vi.fn(async () => 'active'),
      remove: vi.fn(async () => undefined),
    };
    const pool = {
      on: vi.fn(),
      query: vi.fn(async () => ({
        rows: [
          {
            file_id: '44444444-4444-4444-8444-444444444444',
            version: 1,
            name: 'active.pdf',
            mime: 'application/pdf',
            size: 100,
            source_kind: 'letter',
          },
        ],
      })),
      end: vi.fn(async () => undefined),
    };
    const queue = {
      getJob: vi.fn(async () => activeJob),
      add: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
    };
    const res = await runOcrBackfill(['--limit=5', '--delay-ms=0'], {
      env: { DATABASE_URL: 'postgres://local', REDIS_URL: 'redis://local' },
      createPool: () => pool as never,
      createQueue: () => ({ queue: queue as never, close: async () => undefined }),
    });
    expect(res).toEqual({
      candidates: 1,
      eligible: 1,
      enqueued: 0,
      lastFileId: '44444444-4444-4444-8444-444444444444',
    });
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('без --include-failed не подбирает failed-файлы с 0 страниц в обход флага, а с --include-failed включает их', async () => {
    const queriesWithoutFailed: string[] = [];
    const poolWithout = {
      on: vi.fn(),
      query: vi.fn(async (sql: string) => {
        queriesWithoutFailed.push(sql);
        return { rows: [] };
      }),
      end: vi.fn(async () => undefined),
    };
    await runOcrBackfill(['--dry-run'], {
      env: { DATABASE_URL: 'postgres://local' },
      createPool: () => poolWithout as never,
    });
    expect(queriesWithoutFailed[0]).toContain("fte.ocr_status IN ('pending', 'partial')");
    expect(queriesWithoutFailed[0]).toMatch(/fte\.ocr_status <> 'failed'\s+AND NOT EXISTS/);

    const queriesWithFailed: string[] = [];
    const poolWith = {
      on: vi.fn(),
      query: vi.fn(async (sql: string) => {
        queriesWithFailed.push(sql);
        return { rows: [] };
      }),
      end: vi.fn(async () => undefined),
    };
    await runOcrBackfill(['--dry-run', '--include-failed'], {
      env: { DATABASE_URL: 'postgres://local' },
      createPool: () => poolWith as never,
    });
    expect(queriesWithFailed[0]).toContain("fte.ocr_status IN ('failed', 'pending', 'partial')");
  });
});
