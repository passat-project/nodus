import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CORRESPONDENCE_EVENTS, FILE_EVENTS } from '@nodus/contracts';

import { getFileOcrConfig } from '../ocr/file-ocr.config.js';
import {
  FileOcrLetterHandler,
  FileOcrRequestedHandler,
  FileOcrVersionHandler,
} from './file-ocr.handler.js';

describe('FileOcrLetterHandler и FileOcrVersionHandler', () => {
  let ocr: { isAvailable: ReturnType<typeof vi.fn> };
  let files: { findById: ReturnType<typeof vi.fn> };
  let queue: { enqueueTriage: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    ocr = { isAvailable: vi.fn(() => true) };
    files = { findById: vi.fn() };
    queue = { enqueueTriage: vi.fn(async () => undefined) };
  });

  it('FileOcrLetterHandler ставит PDF и растровые вложения письма с приоритетом letter и пропускает архивы', async () => {
    files.findById
      .mockResolvedValueOnce({ id: 'f-pdf', name: 'scan.pdf', mime: 'application/pdf', version: 1 })
      .mockResolvedValueOnce({ id: 'f-heic', name: 'photo.HEIC', mime: 'image/heic', version: 1 })
      .mockResolvedValueOnce({
        id: 'f-zip',
        name: 'arch.zip',
        mime: 'application/zip',
        version: 1,
      });

    const handler = new FileOcrLetterHandler(ocr as never, files as never, queue as never);
    await handler.handle({
      id: 'e1',
      type: CORRESPONDENCE_EVENTS.LETTER_RECEIVED,
      actorId: null,
      aggregateType: 'letter',
      aggregateId: 'l1',
      payload: { fileIds: ['f-pdf', 'f-heic', 'f-zip'] },
      createdAt: new Date().toISOString(),
    });

    expect(queue.enqueueTriage).toHaveBeenCalledTimes(2);
    expect(queue.enqueueTriage).toHaveBeenNthCalledWith(1, 'f-pdf', 'letter', 1);
    expect(queue.enqueueTriage).toHaveBeenNthCalledWith(2, 'f-heic', 'letter', 1);
  });

  it('FileOcrLetterHandler подписан и на letter_attachment_uploaded для исходящих писем (#464)', async () => {
    expect(FileOcrLetterHandler.eventTypes).toContain(CORRESPONDENCE_EVENTS.LETTER_RECEIVED);
    expect(FileOcrLetterHandler.eventTypes).toContain(
      CORRESPONDENCE_EVENTS.LETTER_ATTACHMENT_UPLOADED,
    );
    files.findById.mockResolvedValueOnce({
      id: 'f-out',
      name: 'outgoing.pdf',
      mime: 'application/pdf',
      version: 1,
    });

    const handler = new FileOcrLetterHandler(ocr as never, files as never, queue as never);
    await handler.handle({
      id: 'e-out',
      type: CORRESPONDENCE_EVENTS.LETTER_ATTACHMENT_UPLOADED,
      actorId: 'u1',
      aggregateType: 'letter',
      aggregateId: 'l-out',
      payload: { fileIds: ['f-out'], role: 'main' },
      createdAt: new Date().toISOString(),
    });

    expect(queue.enqueueTriage).toHaveBeenCalledWith('f-out', 'letter', 1);
  });

  it('при OCR_ENABLED=false обработчики ничего не ставят в очередь', async () => {
    ocr.isAvailable.mockReturnValue(false);
    const letterHandler = new FileOcrLetterHandler(ocr as never, files as never, queue as never);
    const versionHandler = new FileOcrVersionHandler(ocr as never, files as never, queue as never);

    await letterHandler.handle({
      id: 'e1',
      type: CORRESPONDENCE_EVENTS.LETTER_RECEIVED,
      actorId: null,
      aggregateType: 'letter',
      aggregateId: 'l1',
      payload: { fileIds: ['f-pdf'] },
      createdAt: new Date().toISOString(),
    });
    await versionHandler.handle({
      id: 'e2',
      type: FILE_EVENTS.VERSION_CREATED,
      actorId: null,
      aggregateType: 'file',
      aggregateId: 'f-docx',
      payload: { fileId: 'f-docx', version: 2 },
      createdAt: new Date().toISOString(),
    });

    expect(files.findById).not.toHaveBeenCalled();
    expect(queue.enqueueTriage).not.toHaveBeenCalled();
  });

  it('FileOcrVersionHandler ставит новую версию документа с приоритетом document', async () => {
    files.findById.mockResolvedValueOnce({
      id: 'f-docx',
      name: 'act.docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      version: 3,
    });
    const handler = new FileOcrVersionHandler(ocr as never, files as never, queue as never);
    await handler.handle({
      id: 'e2',
      type: FILE_EVENTS.VERSION_CREATED,
      actorId: null,
      aggregateType: 'file',
      aggregateId: 'f-docx',
      payload: { fileId: 'f-docx', version: 3 },
      createdAt: new Date().toISOString(),
    });
    expect(queue.enqueueTriage).toHaveBeenCalledWith('f-docx', 'document', 3);
  });

  it('FileOcrRequestedHandler ставит file.ocr_requested с заданным приоритетом (letter/document)', async () => {
    files.findById.mockResolvedValueOnce({
      id: 'f-body',
      name: 'body.pdf',
      mime: 'application/pdf',
      version: 1,
    });
    const handler = new FileOcrRequestedHandler(ocr as never, files as never, queue as never);
    await handler.handle({
      id: 'e3',
      type: FILE_EVENTS.OCR_REQUESTED,
      actorId: null,
      aggregateType: 'file',
      aggregateId: 'f-body',
      payload: { fileId: 'f-body', sourceKind: 'letter' },
      createdAt: new Date().toISOString(),
    });
    expect(queue.enqueueTriage).toHaveBeenCalledWith('f-body', 'letter', 1);
  });

  it('FileOcrRequestedHandler пропускает chat_doc и chat_image при OCR_CHAT_ENABLED=false и ставит при true (#1250)', async () => {
    files.findById
      .mockResolvedValueOnce({ id: 'f-doc', name: 'spec.pdf', mime: 'application/pdf', version: 1 })
      .mockResolvedValueOnce({ id: 'f-img', name: 'shot.png', mime: 'image/png', version: 1 });

    const enabledHandler = new FileOcrRequestedHandler(
      ocr as never,
      files as never,
      queue as never,
      getFileOcrConfig({ OCR_CHAT_ENABLED: 'true' }),
    );
    await enabledHandler.handle({
      id: 'e4',
      type: FILE_EVENTS.OCR_REQUESTED,
      actorId: null,
      aggregateType: 'file',
      aggregateId: 'f-doc',
      payload: { fileId: 'f-doc', sourceKind: 'chat_doc' },
      createdAt: new Date().toISOString(),
    });
    await enabledHandler.handle({
      id: 'e5',
      type: FILE_EVENTS.OCR_REQUESTED,
      actorId: null,
      aggregateType: 'file',
      aggregateId: 'f-img',
      payload: { fileId: 'f-img', sourceKind: 'chat_image' },
      createdAt: new Date().toISOString(),
    });
    expect(queue.enqueueTriage).toHaveBeenNthCalledWith(1, 'f-doc', 'chat_doc', 1);
    expect(queue.enqueueTriage).toHaveBeenNthCalledWith(2, 'f-img', 'chat_image', 1);

    queue.enqueueTriage.mockClear();
    files.findById.mockClear();
    const disabledHandler = new FileOcrRequestedHandler(
      ocr as never,
      files as never,
      queue as never,
      getFileOcrConfig({ OCR_CHAT_ENABLED: 'false' }),
    );
    await disabledHandler.handle({
      id: 'e6',
      type: FILE_EVENTS.OCR_REQUESTED,
      actorId: null,
      aggregateType: 'file',
      aggregateId: 'f-img',
      payload: { fileId: 'f-img', sourceKind: 'chat_image' },
      createdAt: new Date().toISOString(),
    });
    expect(files.findById).not.toHaveBeenCalled();
    expect(queue.enqueueTriage).not.toHaveBeenCalled();
  });
});
