import { describe, expect, it } from 'vitest';

import { demoConversations, demoMessages } from '../../../../shared/mocks/data/chat.js';
import { demoTasks } from '../../../../shared/mocks/data/tasks.js';
import { getMockActor } from '../../../../shared/mocks/mock-actor.js';
import { collectMockBacklinks } from './backlinks-handlers.js';

describe('MSW parity: обратные ссылки (#1395)', () => {
  it('collectMockBacklinks скрывает личную беседу от постороннего пользователя', () => {
    const targetTask = demoTasks[0]!;
    const directConv = demoConversations.find((c) => c.type === 'direct');
    if (!directConv) return;
    const memberId = directConv.membersPreview[0]?.id ?? getMockActor().id;
    const outsider = { ...getMockActor(), id: '99999999-9999-4999-8999-999999999999' };
    const memberActor = { ...getMockActor(), id: memberId };

    const msgId = '88888888-8888-4888-8888-888888888888';
    demoMessages.push({
      ...demoMessages[0]!,
      id: msgId,
      conversationId: directConv.id,
      text: `Обсуждаем задачу portal://task/${targetTask.id}`,
      deletedAt: null,
      createdAt: '2026-12-11T12:00:00.000Z',
    });

    try {
      const asMember = collectMockBacklinks('task', targetTask.id, memberActor);
      const asOutsider = collectMockBacklinks('task', targetTask.id, outsider);
      expect(asMember.some((item) => item.messageId === msgId)).toBe(true);
      expect(asOutsider.some((item) => item.messageId === msgId)).toBe(false);
    } finally {
      const idx = demoMessages.findIndex((m) => m.id === msgId);
      if (idx >= 0) demoMessages.splice(idx, 1);
    }
  });
});
