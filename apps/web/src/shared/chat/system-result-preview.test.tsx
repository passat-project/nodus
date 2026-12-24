// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type ChatMessage } from '@nodus/contracts';

import { ViewerHostProvider } from '../files/viewer-host.js';
import { useJumpStore } from './jump-store.js';
import { SystemMessageRow } from './system-message-row.js';

function makeMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'msg-1',
    conversationId: 'conv-1',
    seq: 1,
    clientMessageId: 'cm-1',
    author: { id: 'u1', displayName: 'Иванов Иван', avatarUrl: null },
    text: '',
    kind: 'system',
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
    createdAt: '2026-12-24T14:00:00.000Z',
    ...overrides,
  };
}

describe('SystemMessageRow: карточка task_result_set (#1848)', () => {
  afterEach(() => cleanup());
  beforeEach(() => useJumpStore.setState({ target: null }));

  it('показывает превью текста, кликабельные файлы с размером и переход к сообщению-источнику', () => {
    const sourceId = '88888888-8888-4888-8888-888888888888';
    const fileId = '99999999-9999-4999-8999-999999999999';
    const open = vi.fn();

    render(
      <ViewerHostProvider open={open}>
        <SystemMessageRow
          message={makeMessage({
            block: {
              kind: 'system',
              event: 'task_result_set',
              excerpt: 'Смета утверждена заказчиком',
              targetMessageId: sourceId,
              files: [
                {
                  fileId,
                  name: 'Смета.pdf',
                  mime: 'application/pdf',
                  size: 51200,
                  url: '/signed/smeta.pdf',
                  pdfUrl: null,
                },
              ],
            },
          })}
        />
      </ViewerHostProvider>,
    );

    expect(screen.getByText(ui.chat.systemMessage.entity.taskResultFromMessage)).toBeTruthy();
    expect(screen.getByText('Смета утверждена заказчиком')).toBeTruthy();
    expect(screen.getByText('Смета.pdf')).toBeTruthy();
    expect(screen.getByText('50 КБ')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Смета\.pdf/ }));
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ fileId, name: 'Смета.pdf', url: '/signed/smeta.pdf' }),
    );

    fireEvent.click(screen.getByRole('button', { name: ui.chat.systemMessage.sourceMessageLink }));
    expect(useJumpStore.getState().target).toMatchObject({
      conversationId: 'conv-1',
      messageId: sourceId,
    });
  });
});
