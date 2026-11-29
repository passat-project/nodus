// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { ui } from '@nodus/contracts';

import { messageTaskDescription } from './message-task-description.js';

const MESSAGE = {
  id: '60000000-0000-4000-8000-000000000001',
  conversationId: '60000000-0000-4000-8000-000000000002',
  threadRootId: null,
};

describe('messageTaskDescription (#863)', () => {
  it('длинный текст обрезается до лимита описания: шапка и ссылка целы', () => {
    const text = Array.from({ length: 500 }, (_, i) => `строка ${i} ${'x'.repeat(20)}`).join('\n');
    const description = messageTaskDescription(MESSAGE, text, null);

    expect(description.length).toBeLessThanOrEqual(5000);
    expect(description.startsWith(ui.chat.toTaskDescriptionHeader)).toBe(true);
    expect(description.endsWith(`?message=${MESSAGE.id}`)).toBe(true);
    expect(description).toContain('…');
  });

  it('тред и тип беседы входят в ссылку-связку', () => {
    const description = messageTaskDescription(
      { ...MESSAGE, threadRootId: '60000000-0000-4000-8000-000000000003' },
      'Ответ в обсуждении',
      'task',
    );

    expect(description).toContain(
      `${window.location.origin}/chat/${MESSAGE.conversationId}` +
        `?tab=tasks&thread=60000000-0000-4000-8000-000000000003&message=${MESSAGE.id}`,
    );
  });
});
