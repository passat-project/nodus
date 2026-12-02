import { describe, expect, it, vi } from 'vitest';

import type { ChatMessageSnapshot } from '../../chat/message-access.port.js';
import { ResultRevisions } from './result-revisions.js';

/** Ревизия результата (#965): выбранные файлы считаются внутри сообщения. */

const snap = (messageId: string, attachmentIds: string[]): ChatMessageSnapshot => ({
  messageId,
  conversationId: 'c1',
  conversationTitle: null,
  excerpt: '',
  attachmentCount: attachmentIds.length,
  attachmentIds,
});

function setup() {
  const repo = {
    create: vi.fn(async () => ({ id: 'r1', text: 'Итог', createdAt: new Date() })),
  };
  const events = { emit: vi.fn(async () => void 0) };
  const service = new ResultRevisions(repo as never, events as never);
  return { service, repo, events };
}

const TASK = {
  id: 't1',
  number: 1,
  creatorId: 'u1',
  assigneeId: 'u2',
  participants: [],
};

describe('ResultRevisions: файлы итога (#965)', () => {
  it('выбор внутри сообщения: выбранные файлы + все файлы сообщений без выбора', async () => {
    const { service, repo } = setup();
    const snaps = [snap('m1', ['a1', 'a2', 'a3']), snap('m2', ['b1', 'b2'])];
    const { fileCount } = await service.create(
      {} as never,
      'u1',
      TASK,
      { text: 'Итог', messageIds: ['m1', 'm2'], attachmentIds: ['a2'] },
      snaps,
    );
    expect(repo.create).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        messageIds: ['m1', 'm2'],
        attachmentIds: ['a2'],
      }),
    );
    expect(fileCount).toBe(3);
  });

  it('пустой список — все вложения сообщений (старые ревизии)', async () => {
    const { service } = setup();
    const { fileCount } = await service.create(
      {} as never,
      'u1',
      TASK,
      { text: 'Итог', messageIds: ['m1', 'm2'], attachmentIds: [] },
      [snap('m1', ['a1', 'a2', 'a3']), snap('m2', ['b1', 'b2'])],
    );
    expect(fileCount).toBe(5);
  });
});
