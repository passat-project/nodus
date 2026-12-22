import { describe, expect, it, vi } from 'vitest';

import { MessageSearchSourceProvider } from './message-search-source.provider.js';

/** Модульные тесты приватности голосовых расшифровок в `MessageSearchSourceProvider` (#1711). */
describe('MessageSearchSourceProvider — приватность голосовых расшифровок (#1711)', () => {
  it('исключает transcriptText голосовых сообщений из body в конфиденциальной беседе', async () => {
    const taskId = '66666666-6666-4666-8666-666666666667';
    const prisma = {
      message: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'msg-voice-secret',
            conversationId: 'conv-task-sec',
            seq: 1n,
            authorId: 'user-1',
            text: 'Голосовое поручение',
            threadRootId: null,
            createdAt: new Date('2026-12-05T10:00:00.000Z'),
            editedAt: null,
            deletedAt: null,
            obliterated: false,
            conversation: { type: 'task', letterId: null, taskId, projectId: null },
            attachments: [
              {
                fileId: '99999999-9999-4999-8999-999999999999',
                name: 'voice.webm',
                kind: 'voice',
                mime: 'audio/webm',
                transcriptText: 'Конфиденциальная сумма договора',
              },
            ],
          },
        ]),
      },
    };
    const taskChat = { confidentialTaskIds: vi.fn(async () => new Set([taskId])) };
    const docs = await new MessageSearchSourceProvider(
      prisma as never,
      undefined,
      undefined,
      taskChat as never,
    ).load(['msg-voice-secret']);
    const doc = docs[0]!;
    expect('deleted' in doc).toBe(false);
    if (!('deleted' in doc)) {
      expect(doc.confidential).toBe(true);
      expect(doc.body).not.toContain('Конфиденциальная сумма договора');
    }
  });
});
