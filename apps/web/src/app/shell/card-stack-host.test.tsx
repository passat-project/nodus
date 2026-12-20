// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CardRef } from './card-stack.js';

const mocks = vi.hoisted(() => ({
  stack: [] as CardRef[],
  closeCard: vi.fn(),
}));

vi.mock('./use-card-stack.js', () => ({
  useCardStack: () => mocks.stack,
  useCloseCard: () => mocks.closeCard,
  useCloseCardAt: () => mocks.closeCard,
}));
vi.mock('./slider-panel.js', () => ({
  SliderPanel: ({ children, dormant }: { children: ReactNode; dormant?: boolean }) => (
    <div data-testid="slider-panel" data-dormant={dormant ? 'true' : 'false'}>
      {children}
    </div>
  ),
}));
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
vi.mock('../../features/tasks/components/task-title.js', () => ({ TaskTitle: () => null }));
vi.mock('../../features/projects/api/projects-api.js', () => ({
  useProjectDetail: () => ({ data: undefined }),
}));
vi.mock('../../features/projects/components/project-card.js', () => ({ ProjectCard: () => null }));
vi.mock('../../features/projects/components/project-title.js', () => ({
  ProjectTitle: () => null,
}));
vi.mock('../../features/correspondence/components/card/letter-card.js', () => ({
  LetterCard: () => null,
}));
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
});
