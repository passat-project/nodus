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
});
