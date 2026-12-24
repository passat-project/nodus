import { writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import { LettersManualCreateService } from './letters-manual-create.service.js';

const REGISTRAR = {
  id: '11111111-1111-4111-8111-111111111111',
  displayName: 'Канцелярия',
  permissions: [Permission.CORRESPONDENCE_REGISTER],
} as unknown as AuthUser;

/** Unit-тесты ручного создания входящего письма (проверка компенсации хранилища, W2-17). */
describe('LettersManualCreateService', () => {
  const tempFiles: string[] = [];

  afterEach(() => {
    for (const filePath of tempFiles.splice(0)) {
      try {
        unlinkSync(filePath);
      } catch {
        // уже удалён
      }
    }
  });

  function makeUploadedFile(): string {
    const filePath = join(tmpdir(), `nodus-manual-create-${Date.now()}-${Math.random()}.pdf`);
    writeFileSync(filePath, Buffer.from('%PDF-1.4 test'));
    tempFiles.push(filePath);
    return filePath;
  }

  function buildService() {
    const repo = { create: vi.fn(async () => 'letter-1') };
    const query = { detail: vi.fn(async () => ({ id: 'letter-1' })) };
    const txRunner = { run: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb({})) };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const storage = {
      save: vi.fn(async (_meta: unknown, stream: AsyncIterable<unknown>) => {
        for await (const chunk of stream) {
          void chunk;
        }
        return { fileId: 'file-1' };
      }),
      remove: vi.fn(async () => undefined),
    };
    const catalog = {
      resolveType: vi.fn(async () => ({
        id: 'type-1',
        direction: 'incoming',
        workflowId: 'wf-1',
      })),
      liveStages: vi.fn(async () => [{ id: 'stage-1', isInitial: true, systemState: 'backlog' }]),
    };
    const service = new LettersManualCreateService(
      repo as never,
      query as never,
      txRunner as never,
      eventBus as never,
      storage as never,
      catalog as never,
    );
    return { service, repo, query, txRunner, storage };
  }

  it('не удаляет файлы в хранилище, если транзакция закоммитилась, но query.detail упал (W2-17)', async () => {
    const { service, query, storage } = buildService();
    query.detail.mockRejectedValueOnce(new Error('transient read error'));
    const path = makeUploadedFile();

    await expect(
      service.create(REGISTRAR, { typeId: 'type-1', mainIndex: 0 }, [
        { name: 'scan.pdf', mime: 'application/pdf', size: 13, path },
      ]),
    ).rejects.toThrow('transient read error');

    expect(storage.save).toHaveBeenCalledTimes(1);
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it('компенсирует (удаляет) загруженные файлы при откате транзакции создания письма', async () => {
    const { service, repo, storage } = buildService();
    repo.create.mockRejectedValueOnce(new Error('db constraint failed'));
    const path = makeUploadedFile();

    await expect(
      service.create(REGISTRAR, { typeId: 'type-1', mainIndex: 0 }, [
        { name: 'scan.pdf', mime: 'application/pdf', size: 13, path },
      ]),
    ).rejects.toThrow('db constraint failed');

    expect(storage.remove).toHaveBeenCalledWith(['file-1']);
  });
});
