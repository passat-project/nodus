import { describe, expect, it, vi } from 'vitest';
import { FILE_EVENTS } from '@nodus/contracts';

import { emitAttachmentsOcrRequested } from './messages-send-prepare.js';

describe('emitAttachmentsOcrRequested (#1250)', () => {
  it('публикует file.ocr_requested с chat_doc для PDF/DOCX и chat_image для растра, пропуская стикеры/GIF/видео/голосовые', async () => {
    const eventBus = { emit: vi.fn(async () => undefined) };
    const tx = { tag: 'tx-1' } as never;

    await emitAttachmentsOcrRequested(
      eventBus,
      [
        { fileId: 'f-pdf', name: 'схема.pdf', mime: 'application/pdf', kind: 'file' },
        {
          fileId: 'f-docx',
          name: 'письмо.docx',
          mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          kind: 'file',
        },
        { fileId: 'f-png', name: 'штамп.png', mime: 'image/png', kind: 'image' },
        { fileId: 'f-gif', name: 'funny.gif', mime: 'image/gif', kind: 'image' },
        { fileId: 'f-sticker', name: 's.webp', mime: 'image/webp', kind: 'sticker' },
        { fileId: 'f-voice', name: 'v.webm', mime: 'audio/webm', kind: 'voice' },
        { fileId: 'f-video', name: 'm.mp4', mime: 'video/mp4', kind: 'video' },
        { fileId: 'f-zip', name: 'arch.zip', mime: 'application/zip', kind: 'file' },
      ],
      tx,
    );

    expect(eventBus.emit).toHaveBeenCalledTimes(3);
    expect(eventBus.emit).toHaveBeenNthCalledWith(
      1,
      tx,
      FILE_EVENTS.OCR_REQUESTED,
      { fileId: 'f-pdf', sourceKind: 'chat_doc' },
      { actorId: null, aggregateType: 'file', aggregateId: 'f-pdf' },
    );
    expect(eventBus.emit).toHaveBeenNthCalledWith(
      2,
      tx,
      FILE_EVENTS.OCR_REQUESTED,
      { fileId: 'f-docx', sourceKind: 'chat_doc' },
      { actorId: null, aggregateType: 'file', aggregateId: 'f-docx' },
    );
    expect(eventBus.emit).toHaveBeenNthCalledWith(
      3,
      tx,
      FILE_EVENTS.OCR_REQUESTED,
      { fileId: 'f-png', sourceKind: 'chat_image' },
      { actorId: null, aggregateType: 'file', aggregateId: 'f-png' },
    );
  });
});
