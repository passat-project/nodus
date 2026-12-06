import { describe, expect, it, vi } from 'vitest';

import { runOcrBackfill } from './backfill-ocr.cli.js';

describe('backfill-ocr.cli (#1264)', () => {
  it('фильтрует форматы, исключает source/body/inline/конфиденциальные задачи и ставит задачи с prepareJobIdForEnqueue', async () => {
    const queries: string[] = [];
    const pool = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('FROM letter_attachments')) {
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
            ],
          };
        }
        if (sql.includes('FROM kb_page_files')) {
          return {
            rows: [
              {
                file_id: '22222222-2222-4222-8222-222222222222',
                version: 2,
                name: 'manual.docx',
                mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                size: 2048,
                source_kind: 'document',
              },
            ],
          };
        }
        return {
          rows: [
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
      end: vi.fn(async () => undefined),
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
      add: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
    };
    const closeQueue = vi.fn(async () => undefined);

    const res = await runOcrBackfill(
      ['--include-chat', '--include-kb', '--limit=10', '--delay-ms=0'],
      {
        env: { DATABASE_URL: 'postgres://local', REDIS_URL: 'redis://local' },
        createPool: () => pool as never,
        createQueue: () => ({ queue: queue as never, close: closeQueue }),
      },
    );

    expect(res).toEqual({ candidates: 3, eligible: 3, enqueued: 3 });
    expect(queries[0]).toContain("la.role NOT IN ('source', 'body')");
    expect(queries[0]).toContain('la.inline = false');
    expect(queries[1]).toContain('FROM kb_page_files');
    expect(queries[2]).toContain('t_chat.confidential = false');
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
  });

  it('dry-run не подключается к Redis и ничего не ставит в очередь', async () => {
    const pool = {
      query: vi.fn(async () => ({ rows: [] })),
      end: vi.fn(async () => undefined),
    };
    const createQueue = vi.fn();
    const res = await runOcrBackfill(['--dry-run'], {
      env: { DATABASE_URL: 'postgres://local' },
      createPool: () => pool as never,
      createQueue,
    });
    expect(res).toEqual({ candidates: 0, eligible: 0, enqueued: 0 });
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
    expect(res).toEqual({ candidates: 1, eligible: 1, enqueued: 0 });
    expect(queue.add).not.toHaveBeenCalled();
  });
});
