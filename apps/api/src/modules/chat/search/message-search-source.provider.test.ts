import { describe, expect, it, vi } from 'vitest';

import { MessageSearchSourceProvider } from './message-search-source.provider.js';

/** Строит базовую строку Prisma-сообщения для тестов провайдера поиска. */
function makeRow(overrides: Record<string, unknown>) {
  return {
    id: 'msg-1',
    conversationId: 'conv-1',
    seq: 1n,
    authorId: 'user-1',
    text: '',
    threadRootId: null,
    createdAt: new Date('2026-12-05T10:00:00.000Z'),
    editedAt: null,
    deletedAt: null,
    obliterated: false,
    conversation: { type: 'group', letterId: null, taskId: null },
    attachments: [],
    ...overrides,
  };
}

/** Строит тестовое PDF-вложение для проверок OCR и ADR-0050. */
function makePdfAttachment(fileId: string, name: string) {
  return { fileId, name, kind: 'file', mime: 'application/pdf', transcriptText: null };
}

/** Строит стаб PrismaService, возвращающий указанный список строк сообщений. */
function makePrisma(rows: unknown[]) {
  return { message: { findMany: vi.fn().mockResolvedValue(rows) } } as never;
}

/** Модульные тесты поискового провайдера сообщений (включая расшифровки голосовых, #1241). */
describe('MessageSearchSourceProvider (#1241)', () => {
  it('включает transcriptText голосового сообщения в body поискового документа', async () => {
    const prisma = {
      message: {
        findMany: vi.fn().mockResolvedValue([
          makeRow({
            seq: 12n,
            attachments: [
              {
                name: 'voice.webm',
                transcriptText: 'Согласовали армирование плиты по разделу КР.',
              },
            ],
          }),
        ]),
      },
    };
    const docs = await new MessageSearchSourceProvider(prisma as never).load(['msg-1']);
    expect(docs).toHaveLength(1);
    const doc = docs[0]!;
    expect('deleted' in doc).toBe(false);
    if (!('deleted' in doc)) {
      expect(doc.body).toContain('Согласовали армирование плиты по разделу КР.');
      expect(doc.keywords).toContain('voice.webm');
      expect(doc.conversationId).toBe('conv-1');
    }
  });

  it('отдаёт tombstone для удалённого сообщения с голосовым', async () => {
    const deletedAt = new Date('2026-12-04T12:05:00.000Z');
    const prisma = {
      message: {
        findMany: vi.fn().mockResolvedValue([
          makeRow({
            id: 'msg-2',
            seq: 13n,
            deletedAt,
            attachments: [{ name: 'voice.webm', transcriptText: 'Удалённый текст' }],
          }),
        ]),
      },
    };
    expect(await new MessageSearchSourceProvider(prisma as never).load(['msg-2'])).toEqual([
      { type: 'message', id: 'msg-2', deleted: true, sourceUpdatedAt: deletedAt },
    ]);
  });

  it('заполняет attachmentFileIds, подмешивает OCR-выдержку через FILE_TEXT_READER и поддерживает loadByFile (#1250)', async () => {
    const pdfId = '11111111-1111-4111-8111-111111111111';
    const pngId = '22222222-2222-4222-8222-222222222222';
    const stickerId = '33333333-3333-4333-8333-333333333333';
    const prisma = {
      message: {
        findMany: vi.fn().mockResolvedValue([
          makeRow({
            id: 'msg-3',
            seq: 15n,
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
          }),
        ]),
      },
    };
    const fileTexts = {
      excerpts: vi.fn(async () => [
        { fileId: pdfId, excerpt: 'Ведомость рабочих чертежей марки КЖ' },
        { fileId: pngId, excerpt: 'Шифр 72-18П-ПТ согласован' },
      ]),
    };

    const fileAccess = { filterTextDenied: vi.fn(async () => new Set<string>()) };
    const provider = new MessageSearchSourceProvider(
      prisma as never,
      fileTexts as never,
      undefined,
      undefined,
      fileAccess as never,
    );
    const docs = await provider.loadByFile(pdfId);

    expect(fileTexts.excerpts).toHaveBeenCalledWith([pdfId, pngId], 1_500);
    expect(docs).toHaveLength(1);
    const doc = docs[0]!;
    expect('deleted' in doc).toBe(false);
    if (!('deleted' in doc)) {
      expect(doc.attachmentFileIds).toEqual([pdfId, pngId]);
      expect(doc.attachmentFileIds).not.toContain(stickerId);
      expect(doc.keywords).toContain('Ведомость рабочих чертежей марки КЖ');
      expect(doc.keywords).toContain('Шифр 72-18П-ПТ согласован');
    }

    // ADR-0050 fail-closed: без FileAccessRegistry или при неизвестном типе / пустом letterId OCR-вложения не индексируются.
    const noAccess = new MessageSearchSourceProvider(prisma as never, fileTexts as never);
    const failClosedDocs = await noAccess.loadByFile(pdfId);
    const fc = failClosedDocs[0]!;
    expect('deleted' in fc).toBe(false);
    if (!('deleted' in fc)) expect(fc.attachmentFileIds).toEqual([]);

    const brokenConvPrisma = {
      message: {
        findMany: vi.fn().mockResolvedValue([
          makeRow({
            id: 'msg-broken',
            text: 'Секрет',
            conversation: { type: 'letter', letterId: null, taskId: null },
          }),
          makeRow({
            id: 'msg-unknown',
            text: 'Секрет',
            conversation: { type: 'vault', letterId: null, taskId: null },
          }),
        ]),
      },
    };
    const brokenDocs = await new MessageSearchSourceProvider(brokenConvPrisma as never).load([
      'msg-broken',
      'msg-unknown',
    ]);
    expect(brokenDocs.every((d) => !('deleted' in d) && d.confidential === true)).toBe(true);
  });

  it('исключает OCR-текст и attachmentFileIds и ставит confidential=true для чата конфиденциального письма (ADR-0050)', async () => {
    const letterId = '44444444-4444-4444-8444-444444444444';
    const secretFileId = '55555555-5555-4555-8555-555555555555';
    const prisma = {
      message: {
        findMany: vi.fn().mockResolvedValue([
          makeRow({
            id: 'msg-secret',
            conversationId: 'conv-letter',
            text: 'Прикрепил конфиденциальный скан',
            conversation: { type: 'letter', letterId, taskId: null },
            attachments: [
              {
                fileId: secretFileId,
                name: 'secret.pdf',
                kind: 'file',
                mime: 'application/pdf',
                transcriptText: null,
              },
            ],
          }),
        ]),
      },
    };
    const fileTexts = {
      excerpts: vi.fn(async () => [{ fileId: secretFileId, excerpt: 'Секретная сумма' }]),
    };
    const letterChat = { textDeniedLetterIds: vi.fn(async () => new Set([letterId])) };

    const docs = await new MessageSearchSourceProvider(
      prisma as never,
      fileTexts as never,
      letterChat as never,
    ).loadByLetter(letterId);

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
    const taskId = '66666666-6666-4666-8666-666666666666';
    const secretFileId = '77777777-7777-4777-8777-777777777777';
    const prisma = makePrisma([
      makeRow({
        id: 'msg-task-secret',
        conversationId: 'conv-task',
        seq: 2n,
        text: 'Прикрепил конфиденциальный расчёт задачи',
        conversation: { type: 'task', letterId: null, taskId },
        attachments: [makePdfAttachment(secretFileId, 'calc.pdf')],
      }),
    ]);
    const fileTexts = {
      excerpts: vi.fn(async () => [{ fileId: secretFileId, excerpt: 'Секретный расчёт' }]),
    };
    const taskChat = { confidentialTaskIds: vi.fn(async () => new Set([taskId])) };

    const docs = await new MessageSearchSourceProvider(
      prisma,
      fileTexts as never,
      undefined,
      taskChat as never,
    ).loadByTask(taskId);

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
    const deniedFileId = '88888888-8888-4888-8888-888888888888';
    const prisma = makePrisma([
      makeRow({
        id: 'msg-forwarded',
        conversationId: 'conv-group',
        seq: 5n,
        text: 'Переслал договор в общий чат',
        attachments: [makePdfAttachment(deniedFileId, 'dogovor.pdf')],
      }),
    ]);
    const fileTexts = { excerpts: vi.fn(async () => []) };
    const fileAccess = { filterTextDenied: vi.fn(async () => new Set([deniedFileId])) };

    const docs = await new MessageSearchSourceProvider(
      prisma,
      fileTexts as never,
      undefined,
      undefined,
      fileAccess as never,
    ).load(['msg-forwarded']);
    expect(fileAccess.filterTextDenied).toHaveBeenCalledWith([deniedFileId]);
    expect(fileTexts.excerpts).not.toHaveBeenCalled();
    const doc = docs[0]!;
    expect('deleted' in doc).toBe(false);
    if (!('deleted' in doc)) {
      expect(doc.attachmentFileIds).toEqual([]);
      expect(doc.payload['primaryTextLen']).toBe('Переслал договор в общий чат'.length);
    }
  });

  it('очищает markdown-разметку (#720) при textFormat=markdown перед записью в body', async () => {
    const prisma = makePrisma([
      makeRow({
        id: 'msg-md',
        text: 'Нужен **расчёт** по {c:red}разделу КЖ{/c} для @[Иван](user-2)',
        textFormat: 'markdown',
      }),
    ]);
    const docs = await new MessageSearchSourceProvider(prisma).load(['msg-md']);
    expect(docs).toHaveLength(1);
    const doc = docs[0]!;
    expect('deleted' in doc).toBe(false);
    if (!('deleted' in doc)) {
      expect(doc.body).toBe('Нужен расчёт по разделу КЖ для @Иван');
      expect(doc.body).not.toContain('**');
      expect(doc.body).not.toContain('{c:red}');
    }
  });
});
