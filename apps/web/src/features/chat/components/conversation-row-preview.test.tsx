// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatMessage, ConversationListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import { useTypingStore } from '../../../shared/socket/typing-store.js';
import { ConversationRowPreview } from './conversation-row-preview.js';

afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: null });
  useTypingStore.setState({ entries: {} });
});

function makeMessage(extra?: Partial<ChatMessage>): ChatMessage {
  return {
    id: 'm1',
    conversationId: 'c1',
    seq: 1,
    clientMessageId: 'cm-1',
    author: { id: 'u1', displayName: 'Иванов Иван', avatarUrl: null },
    text: '',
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
    kind: 'text',
    block: null,
    createdAt: '2026-12-12T10:00:00Z',
    ...extra,
  };
}

function makeConversation(lastMessage: ChatMessage | null): ConversationListItem {
  return {
    id: 'c1',
    type: 'group',
    title: 'Чат',
    avatarUrl: null,
    myRole: 'member',
    permissions: {
      post: 'member',
      addMembers: 'admin',
      removeMembers: 'admin',
      changeInfo: 'admin',
      manageSettings: 'owner',
    },
    draft: null,
    visibility: null,
    description: null,
    project: null,
    task: null,
    letter: null,
    membersPreview: [],
    membersCount: 2,
    lastMessage,
    lastActivityAt: '2026-12-12T10:00:00Z',
    unreadCount: 0,
    unread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
    following: true,
    entityClosed: false,
    myLastReadSeq: 1,
    pinned: false,
    muted: false,
    snoozed: false,
    hidden: false,
  };
}

describe('ConversationRowPreview (#733)', () => {
  it('форматирует превью для system, transition, action, press и step_message блоков', () => {
    const cases: Array<{ msg: ChatMessage; expected: RegExp }> = [
      {
        msg: makeMessage({
          kind: 'system',
          block: { kind: 'system', event: 'chat_renamed', title: 'Сектор А' },
        }),
        expected: /Изменил название чата на «Сектор А»/,
      },
      {
        msg: makeMessage({
          kind: 'system',
          text: 'Историческая строка',
          block: null,
        }),
        expected: /Историческая строка/,
      },
      {
        msg: makeMessage({
          kind: 'task_transition',
          block: {
            kind: 'task_transition',
            taskId: 't1',
            recordId: 'r1',
            transitionName: 'Взять',
            fromStageName: 'Новая',
            toStageName: 'В работе',
            commentLabel: null,
            result: null,
          },
        }),
        expected: /Взять · Новая → В работе/,
      },
      {
        msg: makeMessage({
          kind: 'task_action',
          block: {
            kind: 'task_action',
            taskId: 't1',
            recordId: 'r1',
            actionName: 'Проверить',
            stageName: 'В работе',
            commentLabel: null,
            result: null,
          },
        }),
        expected: /Действие: Проверить/,
      },
      {
        msg: makeMessage({
          kind: 'task_press',
          block: {
            kind: 'task_press',
            taskId: 't1',
            transitionName: 'Согласовать',
            state: 'returned',
            fileCount: null,
            returnCount: 1,
          },
        }),
        expected: /Согласовать ·/,
      },
      {
        msg: makeMessage({
          kind: 'task_press',
          block: {
            kind: 'task_press',
            taskId: 't1',
            transitionName: 'Согласовать',
            state: 'pressed',
            fileCount: null,
            returnCount: null,
          },
        }),
        expected: /Согласовать ·/,
      },
      {
        msg: makeMessage({
          kind: 'step_message',
          block: {
            kind: 'step_message',
            buttonName: 'Готово',
            sourceKind: 'task',
            sourceId: 't1',
            text: 'Автосообщение шага',
          },
        }),
        expected: /Автосообщение шага/,
      },
      {
        msg: makeMessage({
          kind: 'text',
          text: '',
          block: null,
        }),
        expected: /^$/,
      },
    ];

    for (const { msg, expected } of cases) {
      const { container, unmount } = render(
        <ConversationRowPreview conversation={makeConversation(msg)} />,
      );
      expect(container.textContent).toMatch(expected);
      unmount();
    }
  });

  it('показывает заглушку для удалённого сообщения', () => {
    render(
      <ConversationRowPreview
        conversation={makeConversation(makeMessage({ deletedAt: '2026-12-12T11:00:00Z' }))}
      />,
    );
    expect(screen.getByText(/удалено/i)).toBeTruthy();
  });

  it('показывает нескольких печатающих, а не одно имя (#1838)', () => {
    const now = Date.now() + 60_000;
    useTypingStore.setState({
      entries: { c1: { u1: now, u2: now } },
    });
    render(
      <ConversationRowPreview
        conversation={{
          ...makeConversation(makeMessage()),
          membersPreview: [
            { id: 'u1', displayName: 'Иванов Иван Иванович', avatarUrl: null },
            { id: 'u2', displayName: 'Петров Пётр Петрович', avatarUrl: null },
          ],
        }}
      />,
    );
    expect(
      screen.getByText(`Иванов Иван ${ui.chat.andConjunction} Петров Пётр ${ui.chat.typingMany}`),
    ).toBeTruthy();
  });

  it('показывает префикс «Обсуждение · Имя:» и «Обсуждение · Вы:» для ответа в треде канала (#1955)', () => {
    useAuthStore.setState({
      user: { id: 'u-me', displayName: 'Климович Александр', permissions: [] } as never,
    });
    const peerReply = makeMessage({
      threadRootId: 'root-1',
      author: { id: 'u2', displayName: 'Иванов Иван Сергеевич', avatarUrl: null },
      text: 'Согласен, давай в 15:00',
    });
    const { container, rerender } = render(
      <ConversationRowPreview conversation={makeConversation(peerReply)} />,
    );
    expect(container.textContent).toContain(`${ui.chat.discussion} · Иванов Иван:`);
    expect(container.textContent).toContain('Согласен, давай в 15:00');

    const myReply = makeMessage({
      threadRootId: 'root-1',
      author: { id: 'u-me', displayName: 'Климович Александр', avatarUrl: null },
      text: 'Ок, перенесу на июль',
    });
    rerender(<ConversationRowPreview conversation={makeConversation(myReply)} />);
    expect(container.textContent).toContain(`${ui.chat.discussion} · ${ui.chat.readByYou}:`);
    expect(container.textContent).toContain('Ок, перенесу на июль');
  });
});
