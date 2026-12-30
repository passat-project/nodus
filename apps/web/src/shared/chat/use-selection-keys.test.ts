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

    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        'Иван Петров: Срочно\n- 150 мм\nпроверить\nАнна Смирнова: размер 2*3*4',
      );
    });
  });

  it('при наличии DOM сохраняет форматирование выделенных markdown-сообщений в text/html с data-nodus-rich (#2042)', async () => {
    const write = vi.fn(async () => undefined);
    const writeText = vi.fn(async () => undefined);
    const captured: Array<{ data: Record<string, Blob> }> = [];
    class FakeClipboardItem {
      data: Record<string, Blob>;
      constructor(data: Record<string, Blob>) {
        this.data = data;
        captured.push(this);
      }
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write, writeText },
    });

    const host = document.createElement('div');
    host.setAttribute('data-chat-message', 'm1');
    host.innerHTML =
      '<span data-slot="message-text"><p><strong>Срочно</strong></p><ul><li>Пункт</li></ul></span>';
    document.body.appendChild(host);
    try {
      copyMessagesAsText([msg({ id: 'm1', textFormat: 'markdown', text: '**Срочно**\n- Пункт' })]);
      await vi.waitFor(() => {
        expect(write).toHaveBeenCalledTimes(1);
      });
      const html = await captured[0]!.data['text/html']!.text();
      expect(html).toContain('data-nodus-rich="1"');
      expect(html).toContain('<strong>Срочно</strong>');
      expect(html).toContain('<ul><li>Пункт</li></ul>');
    } finally {
      host.remove();
      vi.unstubAllGlobals();
    }
  });
});
