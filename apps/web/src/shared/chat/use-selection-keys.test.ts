// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { copyMessagesAsText } from './use-selection-keys.js';

const msg = (overrides: Partial<ChatMessage>): ChatMessage => ({
  id: 'm1',
  conversationId: 'conv-1',
  seq: 1,
  clientMessageId: 'client-1',
  author: { id: 'u1', displayName: 'Иван Петров Сергеевич', avatarUrl: null },
  text: 'текст',
  textFormat: 'plain',
  replyToId: null,
  reply: null,
  deletedAt: null,
  pinned: false,
  forwardedFrom: null,
  threadRootId: null,
  threadRepliesCount: 0,
  reactions: [],
  attachments: [],
  editedAt: null,
  readAt: null,
  readBy: [],
  urgent: false,
  mentionedUserIds: [],
  linkPreview: null,
  createdAt: '2026-12-19T10:00:00.000Z',
  ...overrides,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('copyMessagesAsText (#1699)', () => {
  it('снимает Markdown и экранирующие слэши для markdown-сообщений и сохраняет * для plain', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    copyMessagesAsText([
      msg({
        id: 'm1',
        textFormat: 'markdown',
        text: '**Срочно**\n\\- 150 мм\n{c:red}проверить{/c}',
      }),
      msg({
        id: 'm2',
        author: { id: 'u2', displayName: 'Анна Смирнова', avatarUrl: null },
        textFormat: 'plain',
        text: 'размер 2*3*4',
      }),
    ]);

    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith(
      'Иван Петров: Срочно\n- 150 мм\nпроверить\nАнна Смирнова: размер 2*3*4',
    );
  });
});
