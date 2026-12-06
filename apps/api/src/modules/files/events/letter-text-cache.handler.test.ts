import { describe, expect, it, vi } from 'vitest';
import { CORRESPONDENCE_EVENTS, type DomainEvent } from '@nodus/contracts';

import type { OcrProvider } from '../../../core/ports/ocr-provider.port.js';
import type { FileObjectRow, FilesRepository } from '../files.repository.js';
import type { FileOcrQueue } from '../ocr/file-ocr.queue.js';
import {
  LetterConfidentialTextHandler,
  LetterDeletedTextHandler,
} from './letter-text-cache.handler.js';

/**
 * Приватность и авто-восстановление кэша текста (#922, #1275, ADR-0050):
 * - письмо стало конфиденциальным или удалено — извлечённый текст вложений сносится at rest;
 * - с письма явно снят гриф (`confidential: true → false`) — поддерживаемые вложения
 *   автоматически возвращаются в очередь фонового OCR (`file-ocr`).
 */

function repo(rows: Partial<FileObjectRow>[] = []) {
  return {
    deleteTextExtracts: vi.fn(async () => 2),
    findByIds: vi.fn(async () => rows as FileObjectRow[]),
  };
}

function ocrMock(available = true): OcrProvider {
  return { isAvailable: vi.fn(() => available) } as unknown as OcrProvider;
}

function queueMock() {
  return { enqueueTriage: vi.fn(async () => undefined) } as unknown as FileOcrQueue & {
    enqueueTriage: ReturnType<typeof vi.fn>;
  };
}

const logger = { setContext: vi.fn(), info: vi.fn() } as never;

function event(payload: Record<string, unknown>): DomainEvent<Record<string, unknown>> {
  return { type: 'event', payload } as DomainEvent<Record<string, unknown>>;
}

describe('LetterConfidentialTextHandler', () => {
  it('включение конфиденциальности удаляет кэш вложений письма', async () => {
    const files = repo();
    const handler = new LetterConfidentialTextHandler(files as unknown as FilesRepository, logger);
    await handler.handle(event({ letterId: 'l-1', confidential: true, fileIds: ['f-1', 'f-2'] }));
    expect(files.deleteTextExtracts).toHaveBeenCalledWith(['f-1', 'f-2']);
  });

  it('обычная правка без явного перехода confidential кэш не трогает и OCR не ставит', async () => {
    const files = repo();
    const queue = queueMock();
    const handler = new LetterConfidentialTextHandler(
      files as unknown as FilesRepository,
      logger,
      undefined,
      ocrMock(true),
      queue,
    );
    await handler.handle(event({ letterId: 'l-1', confidential: false, fileIds: ['f-1'] }));
    await handler.handle(
      event({
        letterId: 'l-1',
        confidential: false,
        changes: [{ field: 'subject', from: 'А', to: 'Б' }],
        fileIds: ['f-1'],
      }),
    );
    await handler.handle(event({ letterId: 'l-1', changes: [] }));
    expect(files.deleteTextExtracts).not.toHaveBeenCalled();
    expect(files.findByIds).not.toHaveBeenCalled();
    expect(queue.enqueueTriage).not.toHaveBeenCalled();
  });

  it('снятие конфиденциальности (true → false) возвращает поддерживаемые вложения в OCR (#1275)', async () => {
    const files = repo([
      { id: 'f-pdf', name: 'Скан.pdf', mime: 'application/pdf', version: 2 },
      {
        id: 'f-docx',
        name: 'Договор.docx',
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        version: 1,
      },
      {
        id: 'f-xlsx',
        name: 'Смета.xlsx',
        mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        version: 1,
      },
      {
        id: 'f-infected',
        name: 'Вирус.pdf',
        mime: 'application/pdf',
        version: 1,
        scanStatus: 'infected',
      },
    ]);
    const queue = queueMock();
    const handler = new LetterConfidentialTextHandler(
      files as unknown as FilesRepository,
      logger,
      undefined,
      ocrMock(true),
      queue,
    );

    // Строковый формат changes от LettersMutationService + дубликат id + карантинный файл.
    await handler.handle(
      event({
        letterId: 'l-1',
        confidential: false,
        changes: [{ field: 'confidential', from: 'true', to: 'false' }],
        fileIds: ['f-pdf', 'f-docx', 'f-xlsx', 'f-infected', 'f-pdf'],
      }),
    );
    expect(files.findByIds).toHaveBeenCalledWith(['f-pdf', 'f-docx', 'f-xlsx', 'f-infected']);
    expect(queue.enqueueTriage).toHaveBeenCalledTimes(2);
    expect(queue.enqueueTriage).toHaveBeenCalledWith('f-pdf', 'letter', 2);
    expect(queue.enqueueTriage).toHaveBeenCalledWith('f-docx', 'letter', 1);

    // Булевый формат changes от LetterStageMover.
    queue.enqueueTriage.mockClear();
    await handler.handle(
      event({
        letterId: 'l-1',
        confidential: false,
        changes: [{ field: 'confidential', from: true, to: false }],
        fileIds: ['f-pdf'],
      }),
    );
    expect(queue.enqueueTriage).toHaveBeenCalledWith('f-pdf', 'letter', 2);
  });

  it('при выключенном OCR или отсутствии очереди снятие конфиденциальности не падает', async () => {
    const files = repo([{ id: 'f-pdf', name: 'Скан.pdf', mime: 'application/pdf', version: 1 }]);
    const queue = queueMock();
    const disabled = new LetterConfidentialTextHandler(
      files as unknown as FilesRepository,
      logger,
      undefined,
      ocrMock(false),
      queue,
    );
    const noQueue = new LetterConfidentialTextHandler(files as unknown as FilesRepository, logger);
    const declassified = event({
      letterId: 'l-1',
      confidential: false,
      changes: [{ field: 'confidential', from: 'true', to: 'false' }],
      fileIds: ['f-pdf'],
    });
    await disabled.handle(declassified);
    await noQueue.handle(declassified);
    expect(files.findByIds).not.toHaveBeenCalled();
    expect(queue.enqueueTriage).not.toHaveBeenCalled();
  });

  it('мусор вместо fileIds не роняет обработчик', async () => {
    const files = repo();
    const handler = new LetterConfidentialTextHandler(files as unknown as FilesRepository, logger);
    await handler.handle(event({ letterId: 'l-1', confidential: true, fileIds: 'oops' }));
    expect(files.deleteTextExtracts).not.toHaveBeenCalled();
  });
});

describe('LetterDeletedTextHandler', () => {
  it('удаление письма сносит кэш его вложений', async () => {
    const files = repo();
    const handler = new LetterDeletedTextHandler(files as unknown as FilesRepository, logger);
    await handler.handle(event({ letterId: 'l-1', fileIds: ['f-1'] }));
    expect(files.deleteTextExtracts).toHaveBeenCalledWith(['f-1']);
  });

  it('подписан на событие удаления письма', () => {
    expect(LetterDeletedTextHandler.eventType).toBe(CORRESPONDENCE_EVENTS.LETTER_DELETED);
    expect(LetterConfidentialTextHandler.eventType).toBe(CORRESPONDENCE_EVENTS.LETTER_UPDATED);
  });
});
