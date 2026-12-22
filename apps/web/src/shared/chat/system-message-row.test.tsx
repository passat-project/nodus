// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CHAT_SYSTEM_AUTHOR_ID, ui, type ChatMessage } from '@nodus/contracts';

import { useJumpStore } from './jump-store.js';
import { registerLinkPreview } from './link-previews.js';
import { SystemMessageRow } from './system-message-row.js';

afterEach(() => {
  cleanup();
  useJumpStore.setState({ target: null });
});

// Тестовый двойник инлайн-чипа задачи (#1501).
registerLinkPreview('task', ({ id }) => (
  <span data-testid={`task-chip-${id}`}>Задача {id.slice(-4)}</span>
));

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

  it('разворачивает ссылки на сущности портала (?cards= и portal://) в системной строке (#1501)', () => {
    const t1 = '11111111-1111-4111-8111-111111111111';
    const t2 = '22222222-2222-4222-8222-222222222222';
    const msg = makeSystemMessage({
      block: null,
      text: `Пользователь создал задачу https://nodus.by/tasks?cards=task:${t1} и portal://task/${t2}`,
    });
    const { container } = render(<SystemMessageRow message={msg} />);
    expect(container.querySelector(`[data-testid="task-chip-${t1}"]`)).not.toBeNull();
    expect(container.querySelector(`[data-testid="task-chip-${t2}"]`)).not.toBeNull();
    expect(container.textContent).not.toContain('https://nodus.by');
  });

  it('сохраняет http(s)-ссылки и ограничивает число чипов системной строки до 3 (#1501)', () => {
    const ids = Array.from(
      { length: 5 },
      (_, i) => `33333333-3333-4333-8333-${String(i + 1).padStart(12, '0')}`,
    );
    const msg = makeSystemMessage({
      block: null,
      text: `Подробности https://example.com/task ${ids.map((id) => `portal://task/${id}`).join(' ')}`,
    });
    const { container } = render(<SystemMessageRow message={msg} />);
    expect(container.querySelector('a[href="https://example.com/task"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-testid^="task-chip-"]').length).toBe(3);
    expect(container.textContent).toContain(`portal://task/${ids[4]}`);
  });

  it('переход к сообщению-источнику — компактная строчная кнопка без ReplyHeader (#1501)', () => {
    const sourceId = '44444444-4444-4444-8444-444444444444';
    const msg = makeSystemMessage({
      block: null,
      replyToId: sourceId,
      reply: {
        id: sourceId,
        author: { id: 'u2', displayName: 'Борис Ночной', avatarUrl: null },
        text: 'Сообщение-источник для системной строки',
        quoteText: null,
        attachmentKind: null,
        deleted: false,
        obliterated: false,
      },
      text: 'Создана задача на основании сообщения',
    });
    const { container } = render(<SystemMessageRow message={msg} />);
    const btn = screen.getByRole('button', { name: ui.chat.systemMessage.sourceMessageLink });
    expect(btn.getAttribute('title')).toContain('Борис Ночной');
    // Имя автора и текст источника не дублируются вторым блоком под строкой.
    expect(container.textContent).not.toContain('Сообщение-источник для системной строки');
    fireEvent.click(btn);
    expect(useJumpStore.getState().target).toMatchObject({
      conversationId: 'conv-1',
      messageId: sourceId,
      threadRootId: null,
    });
  });

  it('бесследно удалённый источник (obliterated) — ссылка перехода не рисуется (#1501)', () => {
    const sourceId = '55555555-5555-4555-8555-555555555555';
    const msg = makeSystemMessage({
      block: null,
      replyToId: sourceId,
      reply: {
        id: sourceId,
        author: { id: 'u2', displayName: 'Борис Ночной', avatarUrl: null },
        text: '',
        quoteText: null,
        attachmentKind: null,
        deleted: true,
        obliterated: true,
      },
      text: 'Создана задача на основании сообщения',
    });
    render(<SystemMessageRow message={msg} />);
    expect(
      screen.queryByRole('button', { name: ui.chat.systemMessage.sourceMessageLink }),
    ).toBeNull();
  });

  it('разворачивает чип сущности в note.text и чистит title для @упоминаний/вложений/удалённого источника (#1501)', () => {
    const taskId = '66666666-6666-4666-8666-666666666666';
    const sourceId = '77777777-7777-4777-8777-777777777777';
    const { unmount } = render(
      <SystemMessageRow
        message={makeSystemMessage({
          block: {
            kind: 'system',
            event: 'task_result_set',
            comment: `Связано с portal://task/${taskId}`,
          },
          replyToId: sourceId,
          reply: {
            id: sourceId,
            author: { id: 'u2', displayName: 'Борис Ночной', avatarUrl: null },
            text: 'Для @[Анна Ночная](user:11111111-1111-4111-8111-111111111111) готово',
            quoteText: null,
            attachmentKind: null,
            deleted: false,
            obliterated: false,
          },
        })}
      />,
    );
    expect(document.querySelector(`[data-testid="task-chip-${taskId}"]`)).not.toBeNull();
    const title = screen
      .getByRole('button', { name: ui.chat.systemMessage.sourceMessageLink })
      .getAttribute('title');
    expect(title).not.toContain('user:');
    expect(title).toContain('Анна Ночная');
    unmount();

    const { unmount: unmountPhoto } = render(
      <SystemMessageRow
        message={makeSystemMessage({
          block: null,
          replyToId: sourceId,
          reply: {
            id: sourceId,
            author: { id: 'u2', displayName: 'Борис Ночной', avatarUrl: null },
            text: '',
            quoteText: null,
            attachmentKind: 'image',
            deleted: false,
            obliterated: false,
          },
          text: 'Создана задача на основании сообщения',
        })}
      />,
    );
    expect(
      screen
        .getByRole('button', { name: ui.chat.systemMessage.sourceMessageLink })
        .getAttribute('title'),
    ).toBe(`Борис Ночной: ${ui.chat.quotePhoto}`);
    unmountPhoto();

    render(
      <SystemMessageRow
        message={makeSystemMessage({
          block: null,
          replyToId: sourceId,
          reply: {
            id: sourceId,
            author: { id: 'u2', displayName: 'Борис Ночной', avatarUrl: null },
            text: 'Удалённый текст',
            quoteText: null,
            attachmentKind: null,
            deleted: true,
            obliterated: false,
          },
          text: 'Создана задача на основании сообщения',
        })}
      />,
    );
    const deletedBtn = screen.getByRole('button', {
      name: ui.chat.systemMessage.sourceMessageLink,
    });
    expect(deletedBtn.getAttribute('title')).toBeNull();
    fireEvent.click(deletedBtn);
    expect(useJumpStore.getState().target?.messageId).toBe(sourceId);
  });
});
