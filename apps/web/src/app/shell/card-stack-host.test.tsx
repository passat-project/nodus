// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CardRef } from './card-stack.js';

const mocks = vi.hoisted(() => ({
  stack: [] as CardRef[],
  closeCard: vi.fn(),
  taskDirty: false,
}));

vi.mock('./use-card-stack.js', () => ({
  useCardStack: () => mocks.stack,
  useCloseCard: () => mocks.closeCard,
  useCloseCardAt: () => mocks.closeCard,
}));
vi.mock('./slider-panel.js', async () => {
  const { useImperativeHandle } = await import('react');
  return {
    SliderPanel: ({
      children,
      dormant,
      closeGuard,
      onClose,
      ref,
    }: {
      children: ReactNode;
      dormant?: boolean;
      closeGuard?: () => boolean;
      onClose?: () => void;
      ref?: React.Ref<{ close: () => void }>;
    }) => {
      const requestClose = () => {
        if (closeGuard?.() === false) return;
        onClose?.();
      };
      useImperativeHandle(ref, () => ({ close: requestClose }));
      return (
        <div data-testid="slider-panel" data-dormant={dormant ? 'true' : 'false'}>
          <button type="button" onClick={requestClose}>
            slider-close
          </button>
          {children}
        </div>
      );
    },
  };
});
vi.mock('../../features/chat/components/use-conversation-tab.js', () => ({
  useConversationTab: () => ['chats', vi.fn()] as const,
}));
vi.mock('../../features/chat/components/messenger-tabs.js', () => ({
  MessengerTabs: () => null,
}));
vi.mock('../../features/chat/components/messenger-body.js', () => ({
  MessengerBody: ({
    conversationId,
    threadRootId,
    onSelectConversation,
  }: {
    conversationId: string;
    threadRootId: string | null;
    onSelectConversation: (id: string) => void;
  }) => (
    <div
      data-testid="messenger-body"
      data-conv={conversationId}
      data-thread={threadRootId ?? 'main'}
    >
      <button type="button" onClick={() => onSelectConversation('conv-2')}>
        switch-to-c2
      </button>
    </div>
  ),
}));
vi.mock('../../features/tasks/components/task-card.js', () => ({ TaskCard: () => null }));
vi.mock('./card-stack-lazy.js', async () => {
  const { useState } = await import('react');
  const { useTaskDraftDirty } = await import('../../shared/tasks/task-draft-guard.js');
  const LazyTaskCard = ({ taskId }: { taskId: string }) => {
    const [mountToken] = useState(() => Math.random().toString(36).slice(2));
    useTaskDraftDirty('description', mocks.taskDirty);
    return <div data-testid="lazy-task-card" data-task-id={taskId} data-mount={mountToken} />;
  };
  return {
    LazyTaskCard,
    LazyBookingCard: () => null,
    LazyCounterpartyCard: () => null,
    LazyEmployeeCard: () => null,
    LazyKbProjectTab: () => null,
    LazyMeetingCard: () => null,
  };
});
vi.mock('../../features/tasks/components/task-title.js', () => ({
  TaskTitle: ({ taskId }: { taskId: string }) => (
    <span data-testid="task-title" data-task-id={taskId} />
  ),
}));
vi.mock('../../features/projects/api/projects-api.js', () => ({
  useProjectDetail: () => ({ data: undefined }),
}));
vi.mock('../../features/projects/components/project-card.js', () => ({ ProjectCard: () => null }));
vi.mock('../../features/projects/components/project-title.js', () => ({
  ProjectTitle: () => null,
}));
vi.mock('../../features/correspondence/components/card/letter-card.js', async () => {
  const { useState } = await import('react');
  const LetterCard = ({ letterId }: { letterId: string }) => {
    const [mountToken] = useState(() => Math.random().toString(36).slice(2));
    return <div data-testid="letter-card" data-letter-id={letterId} data-mount={mountToken} />;
  };
  return { LetterCard };
});
vi.mock('../../features/correspondence/components/card/letter-title.js', () => ({
  LetterTitle: () => null,
}));
vi.mock('../../features/directory/api/directory-api.js', () => ({
  useUsersList: () => ({ data: undefined }),
}));
vi.mock('../../features/directory/components/employee-card.js', () => ({
  EmployeeCard: () => null,
}));
vi.mock('../../features/crm/components/counterparty-card.js', () => ({
  CounterpartyCard: () => null,
}));
vi.mock('../../shared/counterparties/queries.js', () => ({
  useCounterpartyCard: () => ({ data: undefined }),
}));

import {
  stageMessengerNavigation,
  stageMessengerThread,
  takeMessengerNavigation,
  takeMessengerThread,
} from '../../shared/chat/messenger-nav.js';
import { CardStackHost } from './card-stack-host.js';

beforeEach(() => {
  mocks.stack = [];
  mocks.closeCard.mockReset();
  mocks.taskDirty = false;
  takeMessengerNavigation();
  takeMessengerThread('conv-1');
  takeMessengerThread('conv-2');
});

afterEach(cleanup);

/**
 * Поведенческие тесты `MessengerEntry` внутри `CardStackHost` (#1264, H2/M6):
 * проверяют явный сброс треда (`null`), возврат в `conv-1` после ручного переключения
 * беседы внутри слайдера (`?cards=messenger:conv-1`, локально `conv-2`) и тишину `dormant`-карточки.
 */
describe('CardStackHost — MessengerEntry навигация из Ctrl+K (#1264)', () => {
  it('явная пристойка threadRootId=null сбрасывает открытый тред обратно в основную ленту', () => {
    stageMessengerThread('conv-1', 'thread-1');
    mocks.stack = [{ kind: 'messenger', id: 'conv-1' }];
    render(<CardStackHost />);

    const body = screen.getByTestId('messenger-body');
    expect(body.getAttribute('data-conv')).toBe('conv-1');
    expect(body.getAttribute('data-thread')).toBe('thread-1');

    act(() => {
      stageMessengerThread('conv-1', null);
    });
    expect(body.getAttribute('data-thread')).toBe('main');
  });

  it('после ручной смены беседы внутри карточки (conv-1 → conv-2) stageMessengerNavigation возвращает в conv-1 с нужным тредом', () => {
    mocks.stack = [{ kind: 'messenger', id: 'conv-1' }];
    render(<CardStackHost />);

    const body = screen.getByTestId('messenger-body');
    fireEvent.click(screen.getByRole('button', { name: 'switch-to-c2' }));
    expect(body.getAttribute('data-conv')).toBe('conv-2');

    // URL остался `?cards=messenger:conv-1`, но внешняя навигация переводит живую карточку обратно в conv-1 + thread-9.
    act(() => {
      stageMessengerNavigation('conv-1', 'thread-9');
    });
    expect(body.getAttribute('data-conv')).toBe('conv-1');
    expect(body.getAttribute('data-thread')).toBe('thread-9');

    // И явный переход в основную ленту той же беседы сбрасывает тред в null.
    act(() => {
      stageMessengerNavigation('conv-1', null);
    });
    expect(body.getAttribute('data-conv')).toBe('conv-1');
    expect(body.getAttribute('data-thread')).toBe('main');
  });

  it('спящая (dormant) карточка мессенджера под другой карточкой не перехватывает навигацию и тред', () => {
    mocks.stack = [
      { kind: 'messenger', id: 'conv-1' },
      { kind: 'task', id: 'task-1' },
    ];
    render(<CardStackHost />);

    const body = screen.getByTestId('messenger-body');
    expect(body.getAttribute('data-conv')).toBe('conv-1');

    act(() => {
      stageMessengerThread('conv-1', 'thread-77');
      stageMessengerNavigation('conv-2', 'thread-88');
    });
    // Спящая карточка не тронула пристойки — они остаются доступны новой верхней карточке.
    expect(body.getAttribute('data-conv')).toBe('conv-1');
    expect(body.getAttribute('data-thread')).toBe('main');
    expect(takeMessengerThread('conv-1')).toBe('thread-77');
    expect(takeMessengerNavigation()).toEqual({
      conversationId: 'conv-2',
      threadRootId: 'thread-88',
    });
  });

  it('замена верхней карточки задачи (replaceTopCard) не перемонтирует LazyTaskCard (#1879)', () => {
    mocks.stack = [{ kind: 'task', id: 'task-1' }];
    const { rerender } = render(<CardStackHost />);

    const cardBefore = screen.getByTestId('lazy-task-card');
    const mountBefore = cardBefore.getAttribute('data-mount');
    expect(cardBefore.getAttribute('data-task-id')).toBe('task-1');

    mocks.stack = [{ kind: 'task', id: 'task-2' }];
    rerender(<CardStackHost />);

    const cardAfter = screen.getByTestId('lazy-task-card');
    expect(cardAfter.getAttribute('data-task-id')).toBe('task-2');
    // Тот же экземпляр TaskCard: левая панель ветки и история «Назад» не сбрасываются.
    expect(cardAfter.getAttribute('data-mount')).toBe(mountBefore);
  });

  it('замена верхней карточки письма (replaceTopCard) не перемонтирует LetterCard (#1887)', () => {
    mocks.stack = [{ kind: 'letter', id: 'letter-1' }];
    const { rerender } = render(<CardStackHost />);

    const cardBefore = screen.getByTestId('letter-card');
    const mountBefore = cardBefore.getAttribute('data-mount');
    expect(cardBefore.getAttribute('data-letter-id')).toBe('letter-1');

    mocks.stack = [{ kind: 'letter', id: 'letter-2' }];
    rerender(<CardStackHost />);

    const cardAfter = screen.getByTestId('letter-card');
    expect(cardAfter.getAttribute('data-letter-id')).toBe('letter-2');
    // Та же карточка письма: «ёлочка» и история «Назад» не сбрасываются.
    expect(cardAfter.getAttribute('data-mount')).toBe(mountBefore);
  });

  it('TaskEntry перехватывает закрытие при несохранённом черновике описания и закрывает после подтверждения (#1968)', async () => {
    const { ui } = await import('@nodus/contracts');
    mocks.taskDirty = true;
    mocks.stack = [{ kind: 'task', id: 'task-1' }];
    render(<CardStackHost />);

    fireEvent.click(screen.getByRole('button', { name: 'slider-close' }));
    expect(mocks.closeCard).not.toHaveBeenCalled();
    expect(screen.getByText(ui.tasks.unsavedDraftTitle)).toBeTruthy();

    // «Остаться» держит карточку открытой.
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.unsavedDraftStay }));
    expect(mocks.closeCard).not.toHaveBeenCalled();
    expect(screen.queryByText(ui.tasks.unsavedDraftTitle)).toBeNull();

    // Повторное закрытие + подтверждение закрывает карточку.
    fireEvent.click(screen.getByRole('button', { name: 'slider-close' }));
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.unsavedDraftDiscard }));
    expect(mocks.closeCard).toHaveBeenCalledTimes(1);
  });
});
