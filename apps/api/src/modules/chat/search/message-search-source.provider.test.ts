import { describe, expect, it, vi } from 'vitest';

import { MessageSearchSourceProvider } from './message-search-source.provider.js';

/** Модульные тесты поискового провайдера сообщений (включая расшифровки голосовых, #1241). */
describe('MessageSearchSourceProvider (#1241)', () => {
  it('включает transcriptText голосового сообщения в body поискового документа', async () => {
    const now = new Date('2026-12-04T12:00:00.000Z');
    const prisma = {
      message: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'msg-1',
            conversationId: 'conv-1',
            seq: 12n,
            authorId: 'user-1',
            text: '',
            threadRootId: null,
            createdAt: now,
            editedAt: null,
            deletedAt: null,
            obliterated: false,
            attachments: [
              {
                name: 'voice.webm',
                transcriptText: 'Согласовали армирование плиты по разделу КР.',
              },
            ],
          },
        ]),
      },
    };

    const provider = new MessageSearchSourceProvider(prisma as never);
    const docs = await provider.load(['msg-1']);

    expect(docs).toHaveLength(1);
    const doc = docs[0]!;
    expect('deleted' in doc).toBe(false);
    if (!('deleted' in doc)) {
      expect(doc.body).toContain('Согласовали армирование плиты по разделу КР.');
      expect(doc.body).toContain('voice.webm');
      expect(doc.conversationId).toBe('conv-1');
    }
  });

  it('отдаёт tombstone для удалённого сообщения с голосовым', async () => {
    const createdAt = new Date('2026-12-04T12:00:00.000Z');
    const deletedAt = new Date('2026-12-04T12:05:00.000Z');
    const prisma = {
      message: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'msg-2',
            conversationId: 'conv-1',
            seq: 13n,
            authorId: 'user-1',
            text: '',
            threadRootId: null,
            createdAt,
            editedAt: null,
            deletedAt,
            obliterated: false,
            attachments: [{ name: 'voice.webm', transcriptText: 'Удалённый текст' }],
          },
        ]),
      },
    };

    const provider = new MessageSearchSourceProvider(prisma as never);
    const docs = await provider.load(['msg-2']);
    expect(docs).toEqual([
      { type: 'message', id: 'msg-2', deleted: true, sourceUpdatedAt: deletedAt },
    ]);
  });

  it('заполняет attachmentFileIds, подмешивает OCR-выдержку через FILE_TEXT_READER и поддерживает loadByFile (#1250)', async () => {
    const now = new Date('2026-12-05T10:00:00.000Z');
    const pdfId = '11111111-1111-4111-8111-111111111111';
    const pngId = '22222222-2222-4222-8222-222222222222';
    const stickerId = '33333333-3333-4333-8333-333333333333';
    const prisma = {
      message: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'msg-3',
            conversationId: 'conv-1',
            seq: 15n,
            authorId: 'user-1',
            text: '',
            threadRootId: null,
            createdAt: now,
            editedAt: null,
            deletedAt: null,
            obliterated: false,
            attachments: [
              {
                fileId: pdfId,
                name: 'схема.pdf',
                kind: 'file',
                mime: 'application/pdf',
                transcriptText: null,
              },
              {
                fileId: pngId,
                name: 'штамп.png',
                kind: 'image',
                mime: 'image/png',
                transcriptText: null,
              },
              {
                fileId: stickerId,
                name: 'sticker.webp',
                kind: 'sticker',
                mime: 'image/webp',
                transcriptText: null,
              },
            ],
          },
        ]),
      },
    };
    const fileTexts = {
      excerpts: vi.fn(async () => [
        { fileId: pdfId, excerpt: 'Ведомость рабочих чертежей марки КЖ' },
        { fileId: pngId, excerpt: 'Шифр 72-18П-ПТ согласован' },
      ]),
    };

    const provider = new MessageSearchSourceProvider(prisma as never, fileTexts as never);
    const docs = await provider.loadByFile(pdfId);

    expect(fileTexts.excerpts).toHaveBeenCalledWith([pdfId, pngId], 1_500);
    expect(docs).toHaveLength(1);
    const doc = docs[0]!;
    expect('deleted' in doc).toBe(false);
    if (!('deleted' in doc)) {
      expect(doc.attachmentFileIds).toEqual([pdfId, pngId]);
      expect(doc.attachmentFileIds).not.toContain(stickerId);
      expect(doc.body).toContain('Ведомость рабочих чертежей марки КЖ');
      expect(doc.body).toContain('Шифр 72-18П-ПТ согласован');
    }
  });

  it('исключает OCR-текст и attachmentFileIds и ставит confidential=true для чата конфиденциального письма (ADR-0050)', async () => {
    const now = new Date('2026-12-05T11:00:00.000Z');
    const letterId = '44444444-4444-4444-8444-444444444444';
    const secretFileId = '55555555-5555-4555-8555-555555555555';
    const prisma = {
      message: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'msg-secret',
            conversationId: 'conv-letter',
            seq: 1n,
            authorId: 'user-1',
            text: 'Прикрепил конфиденциальный скан',
            threadRootId: null,
            createdAt: now,
            editedAt: null,
            deletedAt: null,
            obliterated: false,
            conversation: { type: 'letter', letterId },
            attachments: [
              {
                fileId: secretFileId,
                name: 'secret.pdf',
                kind: 'file',
                mime: 'application/pdf',
                transcriptText: null,
              },
            ],
          },
        ]),
      },
    };
    const fileTexts = {
      excerpts: vi.fn(async () => [{ fileId: secretFileId, excerpt: 'Секретная сумма' }]),
    };
    const letterChat = {
      textDeniedLetterIds: vi.fn(async () => new Set([letterId])),
    };

    const provider = new MessageSearchSourceProvider(
      prisma as never,
      fileTexts as never,
      letterChat as never,
    );
    const docs = await provider.loadByLetter(letterId);

    expect(letterChat.textDeniedLetterIds).toHaveBeenCalledWith([letterId]);
    expect(fileTexts.excerpts).not.toHaveBeenCalled();
    expect(docs).toHaveLength(1);
    const doc = docs[0]!;
    if (!('deleted' in doc)) {
      expect(doc.confidential).toBe(true);
      expect(doc.attachmentFileIds).toEqual([]);
      expect(doc.body).not.toContain('Секретная сумма');
    }
  });

  it('исключает OCR-текст и ставит confidential=true для чата конфиденциальной задачи (ADR-0050, #1251)', async () => {
    const now = new Date('2026-12-05T11:30:00.000Z');
    const taskId = '66666666-6666-4666-8666-666666666666';
    const secretFileId = '77777777-7777-4777-8777-777777777777';
    const prisma = {
      message: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'msg-task-secret',
            conversationId: 'conv-task',
            seq: 2n,
            authorId: 'user-1',
            text: 'Прикрепил конфиденциальный расчёт задачи',
            threadRootId: null,
            createdAt: now,
            editedAt: null,
            deletedAt: null,
            obliterated: false,
            conversation: { type: 'task', letterId: null, taskId },
            attachments: [
              {
                fileId: secretFileId,
                name: 'calc.pdf',
                kind: 'file',
                mime: 'application/pdf',
                transcriptText: null,
              },
            ],
          },
        ]),
      },
    };
    const fileTexts = {
      excerpts: vi.fn(async () => [{ fileId: secretFileId, excerpt: 'Секретный расчёт' }]),
    };
    const taskChat = {
      confidentialTaskIds: vi.fn(async () => new Set([taskId])),
    };

    const provider = new MessageSearchSourceProvider(
      prisma as never,
      fileTexts as never,
      undefined,
      taskChat as never,
    );
    const docs = await provider.loadByTask(taskId);

    expect(taskChat.confidentialTaskIds).toHaveBeenCalledWith([taskId]);
    expect(fileTexts.excerpts).not.toHaveBeenCalled();
    expect(docs).toHaveLength(1);
    const doc = docs[0]!;
    if (!('deleted' in doc)) {
      expect(doc.confidential).toBe(true);
      expect(doc.attachmentFileIds).toEqual([]);
      expect(doc.body).not.toContain('Секретный расчёт');
    }
  });

  it('исключает из обычного чата ранее пересланный файл, ставший запрещённым по FileAccessRegistry (ADR-0050, #1264)', async () => {
    const now = new Date('2026-12-05T12:00:00.000Z');
    const deniedFileId = '88888888-8888-4888-8888-888888888888';
    const prisma = {
      message: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'msg-forwarded',
            conversationId: 'conv-group',
            seq: 5n,
            authorId: 'user-1',
            text: 'Переслал договор в общий чат',
            threadRootId: null,
            createdAt: now,
            editedAt: null,
            deletedAt: null,
            obliterated: false,
            conversation: { type: 'group', letterId: null, taskId: null },
            attachments: [
              {
                fileId: deniedFileId,
                name: 'dogovor.pdf',
                kind: 'file',
                mime: 'application/pdf',
                transcriptText: null,
              },
            ],
          },
        ]),
      },
    };
    const fileTexts = { excerpts: vi.fn(async () => []) };
    const fileAccess = { filterTextDenied: vi.fn(async () => new Set([deniedFileId])) };

    const provider = new MessageSearchSourceProvider(
      prisma as never,
      fileTexts as never,
      undefined,
      undefined,
      fileAccess as never,
    );
    const docs = await provider.load(['msg-forwarded']);
    expect(fileAccess.filterTextDenied).toHaveBeenCalledWith([deniedFileId]);
    expect(fileTexts.excerpts).not.toHaveBeenCalled();
    const doc = docs[0]!;
    expect('deleted' in doc).toBe(false);
    if (!('deleted' in doc)) {
      expect(doc.attachmentFileIds).toEqual([]);
      expect(doc.payload['primaryTextLen']).toBe('Переслал договор в общий чат'.length);
    }
  });
});
