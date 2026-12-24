import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser } from '@nodus/contracts';

import { DOCUMENT_URL_TTL_SECONDS } from '../../core/crypto/signed-url.service.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { FilesController } from './files.controller.js';

const actor: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'user@nodus.by',
  name: 'Иванов Иван',
  role: 'member',
  permissions: [],
  modules: ['tasks', 'files'],
} as unknown as AuthUser;

describe('FilesController.view (#1833)', () => {
  it('возвращает метаданные, подписанный url и Cache-Control: no-store для доступного PDF', async () => {
    const fileId = '22222222-2222-4222-8222-222222222222';
    const officeSession = {
      resolveAccess: vi.fn(async () => ({
        file: {
          id: fileId,
          name: 'Отчёт.pdf',
          mime: 'application/pdf',
          size: BigInt(4096),
          version: 1,
          scanStatus: 'clean',
        },
      })),
    };
    const derivatives = { find: vi.fn() };
    const signedUrls = {
      fileContentUrl: vi.fn(() => `/api/v1/files/${fileId}/content?sig=ok`),
      fileDerivativeUrl: vi.fn(),
    };
    const reply = { header: vi.fn() };
    const controller = new FilesController(
      {} as never,
      derivatives as never,
      {} as never,
      signedUrls as never,
      officeSession as never,
    );

    const res = await controller.view(fileId, actor, reply as never);
    expect(res).toEqual({
      id: fileId,
      name: 'Отчёт.pdf',
      mime: 'application/pdf',
      size: 4096,
      url: `/api/v1/files/${fileId}/content?sig=ok`,
      previewKind: 'pdf',
    });
    expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(signedUrls.fileContentUrl).toHaveBeenCalledWith(fileId, {
      version: 1,
      ttlSeconds: DOCUMENT_URL_TTL_SECONDS,
    });
    expect(derivatives.find).not.toHaveBeenCalled();
  });

  it('возвращает pdfUrl для офисного документа с готовым PDF-дериватом', async () => {
    const fileId = '33333333-3333-4333-8333-333333333333';
    const officeSession = {
      resolveAccess: vi.fn(async () => ({
        file: {
          id: fileId,
          name: 'Договор.docx',
          mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          size: BigInt(8192),
          version: 2,
          scanStatus: 'clean',
        },
      })),
    };
    const derivatives = { find: vi.fn(async () => ({ status: 'ready' })) };
    const signedUrls = {
      fileContentUrl: vi.fn(() => `/api/v1/files/${fileId}/content?sig=1`),
      fileDerivativeUrl: vi.fn(() => `/api/v1/files/${fileId}/derivatives/pdf?sig=2`),
    };
    const reply = { header: vi.fn() };
    const controller = new FilesController(
      {} as never,
      derivatives as never,
      {} as never,
      signedUrls as never,
      officeSession as never,
    );

    const res = await controller.view(fileId, actor, reply as never);
    expect(res.previewKind).toBe('office');
    expect(res.pdfUrl).toBe(`/api/v1/files/${fileId}/derivatives/pdf?sig=2`);
    expect(derivatives.find).toHaveBeenCalledWith(fileId, 2, 'pdf');
  });

  it('возвращает 410 FILE_QUARANTINED для заражённого файла и 404 без officeSession', async () => {
    const fileId = '44444444-4444-4444-8444-444444444444';
    const infectedController = new FilesController(
      {} as never,
      { find: vi.fn() } as never,
      {} as never,
      { fileContentUrl: vi.fn(), fileDerivativeUrl: vi.fn() } as never,
      {
        resolveAccess: vi.fn(async () => ({
          file: {
            id: fileId,
            name: 'bad.pdf',
            mime: 'application/pdf',
            size: BigInt(100),
            version: 1,
            scanStatus: 'infected',
          },
        })),
      } as never,
    );

    await expect(
      infectedController.view(fileId, actor, { header: vi.fn() } as never),
    ).rejects.toMatchObject({
      code: ErrorCode.FILE_QUARANTINED,
    });

    const noOfficeController = new FilesController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      noOfficeController.view(fileId, actor, { header: vi.fn() } as never),
    ).rejects.toBeInstanceOf(DomainException);
  });
});
