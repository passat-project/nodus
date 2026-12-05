import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import { FileTextService } from './file-text.service.js';

describe('OCR изображений on-demand и приватность FileAccessRegistry.isTextDenied', () => {
  it('FileTextService.extract распознаёт растровое изображение через OcrProvider и сохраняет в кэш', async () => {
    const file = {
      id: '11111111-1111-4111-8111-111111111111',
      ownerId: 'u1',
      bucket: 'nodus',
      key: 'files/scan.jpg',
      version: 1,
      name: 'scan.jpg',
      mime: 'image/jpeg',
      size: 2048,
      scanStatus: 'clean',
      derivedFrom: null,
      createdAt: new Date(),
    };
    const repo = { findTextExtract: vi.fn(async () => null), saveTextExtract: vi.fn() };
    const driver = {
      get: vi.fn(async () =>
        Readable.from([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])]),
      ),
    };
    const office = {
      resolveAccess: vi.fn(async () => ({ file, canEdit: false, textDenied: false })),
    };
    const pagesRepo = {
      upsertPages: vi.fn(async () => undefined),
      saveExtractSummary: vi.fn(async () => undefined),
    };
    const ocr = {
      isAvailable: vi.fn(() => true),
      recognizeImage: vi.fn(async () => ({
        totalPages: 1,
        elapsedMs: 320,
        pages: [{ page: 1, text: 'Акт приёмки № 42', confidence: 0.96, rotation: 0, error: null }],
      })),
    };
    const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };

    const service = new FileTextService(
      repo as never,
      driver as never,
      office as never,
      logger as never,
      pagesRepo as never,
      ocr as never,
    );

    const res = await service.extract(file.id, 'u1');
    expect(res.kind).toBe('image');
    expect(res.ocrStatus).toBe('ready');
    expect(res.pages).toEqual([
      { page: 1, text: 'Акт приёмки № 42', source: 'ocr', confidence: 0.96 },
    ]);
    expect(ocr.recognizeImage).toHaveBeenCalledWith(
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(pagesRepo.upsertPages).toHaveBeenCalledOnce();
    expect(pagesRepo.saveExtractSummary).toHaveBeenCalledOnce();

    // Проверка обрезки maxChars (60 000 знаков) и очистки C0 в синхронном ответе OCR
    ocr.recognizeImage.mockResolvedValueOnce({
      totalPages: 1,
      elapsedMs: 120,
      pages: [
        {
          page: 1,
          text: `\u0000${'А'.repeat(70_000)}`,
          confidence: 0.95,
          rotation: 0,
          error: null,
        },
      ],
    });
    const clipped = await service.extract(file.id, 'u1');
    expect(clipped.truncated).toBe(true);
    expect(clipped.chars).toBe(60_000);
    expect(clipped.pages[0]?.text.includes('\u0000')).toBe(false);

    // Проверка перепроверки конфиденциальности ПОСЛЕ OCR
    office.resolveAccess
      .mockResolvedValueOnce({ file, canEdit: false, textDenied: false })
      .mockResolvedValueOnce({ file, canEdit: false, textDenied: true });
    await expect(service.extract(file.id, 'u1')).rejects.toMatchObject({
      code: ErrorCode.FILE_TEXT_FORBIDDEN,
    });
  });

  it('FileAccessRegistry.isTextDenied опрашивает контрибьюторов контекста', async () => {
    const denyContributor = {
      fileAccessContext: 'letter',
      check: vi.fn(),
      isTextDenied: vi.fn(async (id: string) => id === 'f-secret'),
    };
    const registry = new FileAccessRegistry({
      getProviders: () => [{ instance: denyContributor }],
    } as never);
    registry.onModuleInit();

    expect(await registry.isTextDenied('f-secret')).toBe(true);
    expect(await registry.isTextDenied('f-public')).toBe(false);
  });
});
