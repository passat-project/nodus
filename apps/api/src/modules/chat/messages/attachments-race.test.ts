import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import { AttachmentsService } from './attachments.service.js';

const OWNER = '00000000-0000-4000-8000-000000000001';

/** Собирает AttachmentsService с минимальными моками для проверки гонок удаления (DATA-05). */
function makeService(repoOverrides: Record<string, unknown>) {
  const storage = {
    save: vi.fn(async () => ({ fileId: '00000000-0000-4000-8000-000000000099', size: 1 })),
    remove: vi.fn(async () => undefined),
  };
  const repo = {
    countUnclaimed: vi.fn(async () => 0),
    lockPendingLimit: vi.fn(async () => undefined),
    findStaleUnclaimed: vi.fn(async () => []),
    deleteUnclaimedByIds: vi.fn(async () => []),
    insertAttachment: vi.fn(async (row: unknown) => row),
    findUnclaimed: vi.fn(async () => null),
    deleteUnclaimed: vi.fn(async () => false),
    ...repoOverrides,
  };
  const service = new AttachmentsService(
    storage as never,
    repo as never,
    { fileContentUrl: vi.fn((id: string) => `/files/${id}`) } as never,
    { enqueue: vi.fn(async () => undefined) } as never,
    { generateFor: vi.fn(async () => undefined) } as never,
    { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() } as never,
    { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) } as never,
  );
  return { service, storage, repo };
}

describe('AttachmentsService: защита от гонки отмены и GC вложений (DATA-05)', () => {
  it('cancel не удаляет файл в S3, если deleteUnclaimed вернул false (вложение уже привязано)', async () => {
    const fileId = '00000000-0000-0000-0000-00000000000f';
    const { service, storage } = makeService({
      findUnclaimed: vi.fn(async () => ({
        id: 'att-1',
        fileId,
        ownerId: OWNER,
        name: 'a.txt',
        size: 1,
        mime: 'text/plain',
        kind: 'file',
        width: null,
        height: null,
        durationMs: null,
        thumbFileId: null,
      })),
      deleteUnclaimed: vi.fn(async () => false),
    });

    await service.cancel(OWNER, 'att-1');

    expect(storage.remove).not.toHaveBeenCalled();
  });

  it('GC брошенных загрузок удаляет в S3 только реально удалённые из БД fileId', async () => {
    const staleA = '00000000-0000-0000-0000-0000000000aa';
    const claimedB = '00000000-0000-0000-0000-0000000000bb';
    const { service, storage } = makeService({
      findStaleUnclaimed: vi.fn(async () => [
        { id: 'att-a', fileId: staleA },
        { id: 'att-b', fileId: claimedB },
      ]),
      deleteUnclaimedByIds: vi.fn(async () => [staleA]),
    });

    await service.upload(OWNER, { name: 'c.txt', mime: 'text/plain', size: 1 }, Readable.from('x'));

    expect(storage.remove).toHaveBeenCalledWith([staleA]);
    expect(storage.remove).not.toHaveBeenCalledWith(expect.arrayContaining([claimedB]));
  });
});
