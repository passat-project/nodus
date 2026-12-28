// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_SYSTEM_AUTHOR_ID, ui, type ChatMessage } from '@nodus/contracts';

import { buildMessageItems } from './message-menu-items.js';
import { TransitionBlock } from './transition-block.js';

const cardOpen = vi.hoisted(() => vi.fn());
vi.mock('../lib/card-bridge.js', () => ({ openCardViaBridge: cardOpen }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const message: ChatMessage = {
  id: 'm1',
  conversationId: 'c1',
  seq: 5,
  clientMessageId: 'task-transition:event-1',
  author: { id: 'u1', displayName: 'Климович А.', avatarUrl: null },
  text: 'Ждём согласование заказчика',
  replyToId: null,
  reply: null,
  threadRootId: null,
  threadRepliesCount: 0,
  reactions: [],
  attachments: [],
  editedAt: null,
  deletedAt: null,
  pinned: false,
  forwardedFrom: null,
  readAt: null,
  readBy: [],
  urgent: false,
  mentionedUserIds: [],
  linkPreview: null,
  kind: 'task_transition',
  block: {
    kind: 'task_transition',
    taskId: '00000000-0000-4000-8000-000000000001',
    recordId: '00000000-0000-4000-8000-000000000002',
    transitionName: 'Приостановить',
    fromStageName: 'В работе',
    toStageName: 'Приостановлена',
    commentLabel: 'Причина приостановки',
    result: { fileCount: 2, messageCount: 1 },
  },
  createdAt: '2026-10-25T10:00:00.000Z',
};

describe('блок перехода в ленте (#380)', () => {
  it('показывает кнопку, переход, подпись и текст причины, строку итога', () => {
    render(<TransitionBlock message={message} />);
    expect(screen.getByText('Приостановить')).toBeTruthy();
    expect(screen.getByText(/В работе → Приостановлена/)).toBeTruthy();
    expect(screen.getByText('Причина приостановки:')).toBeTruthy();
    expect(screen.getByText(/Ждём согласование заказчика/)).toBeTruthy();
    expect(screen.getByText(/Итог обновлён · 2 файла · 1 сообщение/)).toBeTruthy();
  });

  it('тонкая строка (#1446, #733): инлайн-имя автора без аватара, время справа', () => {
    const { container } = render(<TransitionBlock message={message} />);
    expect(screen.getByText(message.author.displayName)).toBeTruthy();
    expect(container.querySelector('button')).toBeNull();
    const time = container.querySelector('time');
    expect(time).toBeTruthy();
    // Только время суток: день ленты назван разделителем, полная дата и автор — в подсказке.
    expect(time?.textContent).toMatch(/^\d{2}:\d{2}$/);
    expect(time?.getAttribute('title')).toContain(message.author.displayName);
  });

  it('блок письма (#55): цель — чип цвета стадии, причина с подписью, без строки итога', () => {
    const letterMessage: ChatMessage = {
      ...message,
      text: 'Это счёт-фактура для бухгалтерии',
      kind: 'letter_transition',
      block: {
        kind: 'letter_transition',
        letterId: '00000000-0000-4000-8000-000000000003',
        recordId: '00000000-0000-4000-8000-000000000004',
        transitionName: 'Отменить регистрацию',
        fromStageName: 'На резолюции',
        toStageName: 'Ошибочно зарегистрировано',
        toStageColor: 'danger',
        commentLabel: 'Причина',
      },
    };
    render(<TransitionBlock message={letterMessage} />);
    expect(screen.getByText('Отменить регистрацию')).toBeTruthy();
    expect(
      screen.getByText('Ошибочно зарегистрировано').closest('span[class*="text-danger"]'),
    ).toBeTruthy();
    expect(screen.getByText('Причина:')).toBeTruthy();
    expect(screen.queryByText(/Итог обновлён/)).toBeNull();
  });

  it('сообщение шага с итогом записи события (#463): задача, стадия, текст итога и клик в карточку', () => {
    const stepMessage: ChatMessage = {
      ...message,
      text: 'Поручение закрыто — итог в задаче',
      kind: 'step_message',
      block: {
        kind: 'step_message',
        text: 'Поручение закрыто — итог в задаче',
        buttonName: 'Выдано в печать',
        sourceKind: 'letter',
        sourceId: '00000000-0000-4000-8000-000000000005',
        eventResult: {
          taskId: '00000000-0000-4000-8000-000000000006',
          number: 42,
          title: 'Подготовить ответ заказчику',
          stageName: 'Выполнена',
          outcome: 'success',
          text: 'Комплект собран и отправлен заказчику',
        },
      },
    };
    render(<TransitionBlock message={stepMessage} />);

    const link = screen.getByRole('button', { name: ui.chat.openTask });
    expect(link.textContent).toBe('Задача №42 «Подготовить ответ заказчику»');
    expect(screen.getByText('Выполнена')).toBeTruthy();
    expect(screen.getByText('Комплект собран и отправлен заказчику')).toBeTruthy();

    fireEvent.click(link);
    expect(cardOpen).toHaveBeenCalledWith({
      kind: 'task',
      id: '00000000-0000-4000-8000-000000000006',
    });
  });

  it('сообщение шага без итога записи события — подпись «Шаг кнопки», без цитаты задачи', () => {
    const stepMessage: ChatMessage = {
      ...message,
      text: 'Просто сообщение шага',
      kind: 'step_message',
      block: {
        kind: 'step_message',
        text: 'Просто сообщение шага',
        buttonName: 'Выдано в печать',
        sourceKind: 'task',
        sourceId: '00000000-0000-4000-8000-000000000007',
      },
    };
    render(<TransitionBlock message={stepMessage} />);

    expect(
      screen.getByText(`${ui.automation.steps.history.viaStep} «Выдано в печать»`),
    ).toBeTruthy();
    expect(screen.getByText('Просто сообщение шага')).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.chat.openTask })).toBeNull();
    expect(screen.queryByText(/^Задача /)).toBeNull();
  });

  it('сообщение от правила (source=rule, #1966): подпись «Правило «…»», без имени при системном авторе', () => {
    const ruleMessage: ChatMessage = {
      ...message,
      author: {
        id: CHAT_SYSTEM_AUTHOR_ID,
        displayName: ui.chat.systemMessage.systemAuthorName,
        avatarUrl: null,
      },
      text: 'Задача создана — проверьте срок',
      kind: 'step_message',
      block: {
        kind: 'step_message',
        text: 'Задача создана — проверьте срок',
        buttonName: 'Контроль новых задач',
        source: 'rule',
        sourceKind: 'task',
        sourceId: '00000000-0000-4000-8000-000000000008',
      },
    };
    render(<TransitionBlock message={ruleMessage} />);

    expect(
      screen.getByText(`${ui.automation.steps.history.viaRule} «Контроль новых задач»`),
    ).toBeTruthy();
    expect(screen.queryByText(ui.chat.systemMessage.systemAuthorName)).toBeNull();
    expect(screen.getByText('Задача создана — проверьте срок')).toBeTruthy();
  });

  it('в меню сообщения нет «Редактировать» у блока перехода', () => {
    const actions = Object.fromEntries(
      [
        'reply',
        'quoteFragment',
        'copy',
        'edit',
        'forward',
        'toTask',
        'markResult',
        'pin',
        'copyLink',
        'favorite',
        'select',
        'delete',
      ].map((key) => [key, vi.fn()]),
    ) as never;
    const { items } = buildMessageItems({
      message,
      mine: true,
      fragment: null,
      isFavorite: false,
      canModerate: true,
      hideFavorite: false,
      taskId: message.block?.kind === 'task_transition' ? message.block.taskId : undefined,
      actions,
    });
    expect(items.some((item) => item.id === 'edit')).toBe(false);
  });
});
