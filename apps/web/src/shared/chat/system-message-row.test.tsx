// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CHAT_SYSTEM_AUTHOR_ID, type ChatMessage } from '@nodus/contracts';

import { useJumpStore } from './jump-store.js';
import { SystemMessageRow } from './system-message-row.js';

afterEach(() => {
  cleanup();
  useJumpStore.setState({ target: null });
});

function makeSystemMessage(extra?: Partial<ChatMessage>): ChatMessage {
  return {
    id: 'sys-1',
    conversationId: 'conv-1',
    seq: 10,
    clientMessageId: 'sys:evt-1',
    author: { id: 'u1', displayName: 'Иванов Иван Иванович', avatarUrl: null },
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
    kind: 'system',
    block: null,
    createdAt: '2026-12-12T10:15:00Z',
    ...extra,
  };
}

describe('SystemMessageRow (#733)', () => {
  it('рендерит историческую строку Bitrix24 без аватара и без «Система Nodus»', () => {
    const msg = makeSystemMessage({
      author: { id: 'sys-b24', displayName: 'Система Nodus', avatarUrl: null },
      text: 'Оксана Левчук изменила крайний срок задачи на 15.12.2026',
      block: null,
    });
    const { container } = render(<SystemMessageRow message={msg} />);
    expect(
      screen.getByText('Оксана Левчук изменила крайний срок задачи на 15.12.2026'),
    ).toBeTruthy();
    expect(container.textContent).not.toContain('Система Nodus');
    expect(container.querySelector('button')).toBeNull();
  });

  it('рендерит просрочку задачи без имени автора и без аватара', () => {
    const msg = makeSystemMessage({
      author: { id: CHAT_SYSTEM_AUTHOR_ID, displayName: 'Система', avatarUrl: null },
      block: {
        kind: 'system',
        event: 'task_overdue',
        systemActor: true,
        deadline: '2026-12-12T15:00:00Z',
      },
    });
    const { container } = render(<SystemMessageRow message={msg} />);
    expect(screen.getByText(/Задача просрочена/)).toBeTruthy();
    expect(container.textContent).not.toContain('Система ·');
    expect(container.querySelector('button')).toBeNull();
  });

  it('рендерит смену кастомных атрибутов с инлайн-именем автора, причиной замка и датой', () => {
    const msg = makeSystemMessage({
      block: {
        kind: 'system',
        event: 'fields_changed',
        entity: 'task',
        items: [{ label: 'Шифр', from: 'АР', to: 'КР', source: 'custom_field' }],
        lockReason: 'Уточнение ГИПа',
      },
    });
    const { container } = render(<SystemMessageRow message={msg} showDate />);
    expect(screen.getByText('Иван Иванов')).toBeTruthy();
    expect(screen.getByText('«Шифр»: АР → КР')).toBeTruthy();
    expect(screen.getByText('Уточнение ГИПа')).toBeTruthy();
    expect(container.querySelector('time')?.textContent).toMatch(/12\.12/);
  });

  it('прыгает к закреплённому сообщению по клику на chat_message_pinned', () => {
    const targetId = '00000000-0000-4000-8000-000000000099';
    const msg = makeSystemMessage({
      block: {
        kind: 'system',
        event: 'chat_message_pinned',
        targetMessageId: targetId,
        excerpt: 'Согласовано директором',
      },
    });
    render(<SystemMessageRow message={msg} />);
    fireEvent.click(screen.getByRole('button', { name: /Закрепил сообщение/ }));
    expect(useJumpStore.getState().target).toMatchObject({
      conversationId: 'conv-1',
      messageId: targetId,
      threadRootId: null,
    });
  });

  it('рендерит все типы системных событий и комментарий в note', () => {
    const events: NonNullable<ChatMessage['block']>[] = [
      { kind: 'system', event: 'chat_members_added', userNames: ['Иван'] },
      { kind: 'system', event: 'chat_member_removed', userName: 'Пётр' },
      { kind: 'system', event: 'chat_member_role_changed', userName: 'Анна', role: 'admin' },
      { kind: 'system', event: 'chat_renamed', title: 'Новый чат' },
      { kind: 'system', event: 'chat_avatar_changed', action: 'set' },
      { kind: 'system', event: 'stage_changed', entity: 'task', toStageName: 'В работе' },
      { kind: 'system', event: 'action_pressed', entity: 'task', actionName: 'Утвердить' },
      { kind: 'system', event: 'assignee_changed', toName: 'Анна' },
      {
        kind: 'system',
        event: 'participants_changed',
        entity: 'task',
        action: 'added',
        userNames: ['Олег'],
      },
      { kind: 'system', event: 'task_result_set', comment: 'Проверено ГИПом' },
      { kind: 'system', event: 'letter_lifecycle', action: 'registered', regNumber: 'ВХ-1' },
      {
        kind: 'system',
        event: 'letter_press',
        transitionName: 'Согласовать',
        pressState: 'returned',
        lockReason: 'Нужна правка подписи',
      },
      { kind: 'system', event: 'project_archived', archived: true },
    ];
    for (const block of events) {
      const { unmount } = render(<SystemMessageRow message={makeSystemMessage({ block })} />);
      unmount();
    }
    render(
      <SystemMessageRow
        message={makeSystemMessage({
          block: { kind: 'system', event: 'task_result_set', comment: 'Проверено ГИПом' },
        })}
      />,
    );
    expect(screen.getByText('Проверено ГИПом')).toBeTruthy();
  });
});
