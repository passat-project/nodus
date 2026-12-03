import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, KB_FILE_TOKEN_PREFIX, KB_LIMITS } from '@nodus/contracts';

import { KbFilesService } from './kb-files.service.js';

/**
 * Юнит-тесты `KbFilesService` (#1208): лимит 25 МБ (413), лимит 100 файлов (409),
 * откат `FILE_STORAGE.remove` при ошибке транзакции БД и выдача `fileContentUrl`.
 */
describe('KbFilesService', () => {
  const actor = { id: '00000000-0000-4000-8000-000000000010', permissions: [] };
  const pageId = '00000000-0000-4000-8000-000000000100';
  const fileId = '00000000-0000-4000-8000-000000000200';
  const writableAccess = { canRead: true, canEdit: true, canManage: false, readOnlyReason: null };

  function makeService(overrides?: {
    pageFilesCount?: number;
    attachThrows?: boolean;
    detachCount?: number;
    remainingBindings?: number;
  }) {
    const repo = {
      findById: vi.fn().mockResolvedValue({
        id: pageId,
        status: 'published',
        space: { id: 's1' },
      }),
      countPageFiles: vi.fn().mockResolvedValue(overrides?.pageFilesCount ?? 0),
      lockPage: vi.fn().mockResolvedValue({ id: pageId, version: 1 }),
      attachFile: overrides?.attachThrows
        ? vi.fn().mockRejectedValue(new Error('db write failed'))
        : vi.fn().mockResolvedValue({ createdAt: new Date('2026-12-02T10:00:00.000Z') }),
      detachFile: vi.fn().mockResolvedValue(overrides?.detachCount ?? 1),
      countFileBindings: vi.fn().mockResolvedValue(overrides?.remainingBindings ?? 0),
      ancestorChain: vi.fn().mockResolvedValue([
        {
          id: pageId,
          parentId: null,
          kind: 'page',
          title: 'Статья',
          status: 'published',
          authorId: actor.id,
        },
      ]),
    };
    const access = {
      resolveSpaceAccess: vi.fn().mockResolvedValue(writableAccess),
      assertSpaceWritable: vi.fn(),
      canReadPage: vi.fn().mockReturnValue(true),
    };
    const txRunner = { run: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const signedUrls = {
      fileContentUrl: vi.fn((id: string) => `/api/v1/files/${id}/content?exp=1&sig=abc`),
    };
    const storage = {
      save: vi.fn().mockResolvedValue({ fileId }),
      remove: vi.fn().mockResolvedValue(undefined),
    };

    return {
      service: new KbFilesService(
        repo as never,
        access as never,
        txRunner as never,
        signedUrls as never,
        storage as never,
      ),
      repo,
      storage,
      signedUrls,
    };
  }

  it('отвергает файл больше 25 МБ с 413 KB_FILE_TOO_LARGE до сохранения в хранилище', async () => {
    const { service, storage } = makeService();
    await expect(
      service.uploadFile(
        actor,
        pageId,
        { name: 'huge.png', mime: 'image/png', size: KB_LIMITS.fileMaxBytes + 1 },
        Readable.from([]),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.KB_FILE_TOO_LARGE, httpStatus: 413 });
    expect(storage.save).not.toHaveBeenCalled();
  });

  it('отвергает загрузку при достижении лимита 100 файлов на страницу (409 KB_FILE_LIMIT)', async () => {
    const { service, storage } = makeService({ pageFilesCount: KB_LIMITS.pageMaxFiles });
    await expect(
      service.uploadFile(
        actor,
        pageId,
        { name: 'img.png', mime: 'image/png', size: 128 },
        Readable.from([Buffer.from('ok')]),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.KB_FILE_LIMIT });
    expect(storage.save).not.toHaveBeenCalled();
  });

  it('сохраняет файл, привязывает к статье и возвращает токен nodus-file:// + подписанный URL', async () => {
    const { service, signedUrls } = makeService();
    const res = await service.uploadFile(
      actor,
      pageId,
      { name: 'screen.png', mime: 'image/png', size: 512 },
      Readable.from([Buffer.from('png')]),
    );

    expect(res).toEqual({
      fileId,
      token: `${KB_FILE_TOKEN_PREFIX}${fileId}`,
      name: 'screen.png',
      mime: 'image/png',
      size: 512,
      url: `/api/v1/files/${fileId}/content?exp=1&sig=abc`,
      createdAt: '2026-12-02T10:00:00.000Z',
    });
    expect(signedUrls.fileContentUrl).toHaveBeenCalledWith(fileId);
  });

  it('удаляет загруженный объект из хранилища при откате транзакции БД', async () => {
    const { service, storage } = makeService({ attachThrows: true });
    await expect(
      service.uploadFile(
        actor,
        pageId,
        { name: 'fail.png', mime: 'image/png', size: 64 },
        Readable.from([Buffer.from('x')]),
      ),
    ).rejects.toThrow('db write failed');
    expect(storage.remove).toHaveBeenCalledWith([fileId]);
  });

  it('deleteFile удаляет объект из FILE_STORAGE только при отвязке последней привязки (без IDOR)', async () => {
    const orphan = makeService({ detachCount: 1, remainingBindings: 0 });
    await orphan.service.deleteFile(actor, pageId, fileId);
    expect(orphan.storage.remove).toHaveBeenCalledWith([fileId]);

    // Чужой fileId (не привязан к этой странице) не трогает хранилище.
    const foreign = makeService({ detachCount: 0, remainingBindings: 0 });
    await foreign.service.deleteFile(actor, pageId, fileId);
    expect(foreign.storage.remove).not.toHaveBeenCalled();

    // Если файл ещё привязан к другой странице, объект сохраняется.
    const shared = makeService({ detachCount: 1, remainingBindings: 1 });
    await shared.service.deleteFile(actor, pageId, fileId);
    expect(shared.storage.remove).not.toHaveBeenCalled();

    // Анти-оракул: читатель без canEdit получает 404 на чужой черновик (до 403 assertSpaceWritable).
    const hidden = makeService();
    hidden.repo.findById.mockResolvedValue({
      id: pageId,
      status: 'draft',
      authorId: '00000000-0000-4000-8000-000000000099',
      space: { id: 's1' },
    });
    const readerAccess = {
      canRead: true,
      canEdit: false,
      canManage: false,
      readOnlyReason: 'no_edit_access',
    };
    const hiddenService = new KbFilesService(
      hidden.repo as never,
      {
        resolveSpaceAccess: vi.fn().mockResolvedValue(readerAccess),
        assertSpaceWritable: vi.fn(() => {
          throw new Error('must not leak 403');
        }),
        canReadPage: vi.fn().mockReturnValue(false),
      } as never,
      { run: vi.fn() } as never,
      hidden.signedUrls as never,
      hidden.storage as never,
    );
    await expect(hiddenService.deleteFile(actor, pageId, fileId)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });
});
