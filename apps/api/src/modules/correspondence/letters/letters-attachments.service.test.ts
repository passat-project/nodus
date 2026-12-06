import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';
import { CORRESPONDENCE_EVENTS, ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import { LettersAttachmentsService } from './letters-attachments.service.js';

vi.mock('node:fs', () => ({
  createReadStream: () => Readable.from(Buffer.from('%PDF-1.4 test')),
}));

const AUTHOR: AuthUser = {
  id: 'u-author',
  email: 'author@nodus.by',
  displayName: 'Автор',
  permissions: [],
};
const REGISTRAR: AuthUser = {
  id: 'u-reg',
  email: 'reg@nodus.by',
  displayName: 'Канцелярия',
  permissions: [Permission.CORRESPONDENCE_REGISTER],
};

describe('LettersAttachmentsService (#464)', () => {
  const tempPath = 'virtual-test.pdf';

  /** Создаёт экземпляр `LettersAttachmentsService` со всеми моками. */
  function makeService(rowOverrides: Record<string, unknown> = {}) {
    const row = {
      id: 'l-1',
      direction: 'outgoing',
      createdBy: 'u-author',
      registeredAt: null,
      systemState: 'backlog',
      addresseeId: null,
      registrarId: null,
      confidential: false,
      signMethod: null,
      deletedAt: null,
      ...rowOverrides,
    };
    const repo = {
      participants: vi.fn().mockResolvedValue([]),
      attachments: vi.fn().mockResolvedValue([]),
      lock: vi.fn(),
      findDetailById: vi.fn().mockResolvedValue(row),
    };
    const attachmentsRepo = {
      deleteByRole: vi.fn().mockResolvedValue([]),
      add: vi.fn(),
      findById: vi.fn(),
      delete: vi.fn(),
    };
    const query = {
      visibleRow: vi.fn().mockResolvedValue(row),
      detail: vi.fn().mockResolvedValue({ id: 'l-1' }),
    };
    const txRunner = { run: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const eventBus = { emit: vi.fn() };
    const storage = {
      save: vi.fn().mockImplementation((_meta: unknown, stream: { destroy?: () => void }) => {
        stream?.destroy?.();
        return Promise.resolve({ fileId: 'f-new' });
      }),
      remove: vi.fn().mockResolvedValue(undefined),
    };
    const service = new LettersAttachmentsService(
      repo as never,
      attachmentsRepo as never,
      query as never,
      txRunner as never,
      eventBus as never,
      storage as never,
    );
    return { service, repo, attachmentsRepo, query, eventBus, storage };
  }

  it('разрешает автору загружать и заменять основной документ в черновике', async () => {
    const ctx = makeService();
    ctx.attachmentsRepo.deleteByRole.mockResolvedValueOnce(['f-old']);

    await ctx.service.upload(AUTHOR, 'l-1', 'main', [
      { path: tempPath, name: 'doc.pdf', mime: 'application/pdf', size: 13 },
    ]);

    expect(ctx.attachmentsRepo.deleteByRole).toHaveBeenCalledWith(expect.anything(), 'l-1', 'main');
    expect(ctx.attachmentsRepo.add).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ letterId: 'l-1', fileId: 'f-new', role: 'main', sortOrder: 0 }),
    );
    expect(ctx.eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CORRESPONDENCE_EVENTS.LETTER_ATTACHMENT_UPLOADED,
      expect.objectContaining({ letterId: 'l-1', role: 'main', fileIds: ['f-new'] }),
      expect.anything(),
    );
    expect(ctx.storage.remove).toHaveBeenCalledWith(['f-old']);
  });

  it('блокирует правку файлов после выхода из черновика и разрешает скан канцелярии после регистрации', async () => {
    const frozen = makeService({ systemState: 'active' });
    await expect(
      frozen.service.upload(AUTHOR, 'l-1', 'main', [
        { path: tempPath, name: 'doc.pdf', mime: 'application/pdf', size: 13 },
      ]),
    ).rejects.toMatchObject({ code: ErrorCode.LETTER_NOT_EDITABLE });

    const registered = makeService({
      systemState: 'active',
      registeredAt: new Date('2026-12-01'),
      signMethod: 'paper',
    });
    await registered.service.upload(REGISTRAR, 'l-1', 'signed_scan', [
      { path: tempPath, name: 'scan.pdf', mime: 'application/pdf', size: 13 },
    ]);
    expect(registered.attachmentsRepo.add).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ role: 'signed_scan' }),
    );
  });

  it('удаляет приложение в черновике и чистит объектное хранилище', async () => {
    const ctx = makeService();
    ctx.attachmentsRepo.findById.mockResolvedValue({
      id: 'att-1',
      fileId: 'f-1',
      role: 'attachment',
    });

    await ctx.service.remove(AUTHOR, 'l-1', 'att-1');

    expect(ctx.attachmentsRepo.delete).toHaveBeenCalledWith(expect.anything(), 'att-1');
    expect(ctx.storage.remove).toHaveBeenCalledWith(['f-1']);
  });

  it('отклоняет пустой список файлов и более одного файла для main/signed_scan', async () => {
    const ctx = makeService();
    await expect(ctx.service.upload(AUTHOR, 'l-1', 'main', [])).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
    const part = { path: tempPath, name: 'a.pdf', mime: 'application/pdf', size: 13 };
    await expect(ctx.service.upload(AUTHOR, 'l-1', 'main', [part, part])).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
  });
});
