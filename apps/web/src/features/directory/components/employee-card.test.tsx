// @vitest-environment jsdom

import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserCard, UserListItem } from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import { stageEmployeeCardTab } from '../../../shared/chat/employee-card-nav.js';
import { EmployeeCard } from './employee-card.js';

/** Карточка сотрудника (#750): профиль — постоянная левая зона, справа
 *  вкладки «Чат/Задачи/Проекты»; панель беседы живёт только на чате и не
 *  сбрасывает своё состояние; смена сотрудника в той же карточке стека
 *  возвращает вкладки к дефолту. Профиль и журналы заменены заглушками —
 *  их механика покрыта своими тестами. */

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const THIRD = '33333333-3333-4333-8333-333333333333';

const state = vi.hoisted(() => ({
  loading: false,
  directEnabled: [] as boolean[],
  directData: undefined as { id: string } | null | undefined,
  resetQueries: vi.fn(),
}));

const CARD = {
  id: OTHER,
  displayName: 'Иван Петров',
  avatarUrl: null,
  managerId: null,
} as unknown as UserCard;
const OTHER_CARD = { ...CARD, id: THIRD, displayName: 'Пётр Сидоров' } as unknown as UserCard;

function user(id: string, displayName: string): UserListItem {
  return { id, displayName, managerId: null, positionName: null } as unknown as UserListItem;
}

const USERS = [user(ME, 'Я Сам'), user(OTHER, 'Иван Петров'), user(THIRD, 'Пётр Сидоров')];

vi.mock('../api/directory-api.js', () => ({
  useUserCard: (id: string) => ({
    data: (state.loading
      ? undefined
      : id === THIRD
        ? OTHER_CARD
        : id === ME
          ? { ...CARD, id: ME, displayName: 'Я Сам' }
          : CARD) as UserCard | undefined,
    isLoading: state.loading,
  }),
  useUsersList: () => ({ data: { items: USERS } }),
  useEmployeePresence: () => 'online',
}));
vi.mock('../lib/use-can-manage-directory.js', () => ({ useCanManageDirectory: () => false }));
vi.mock('../../../shared/api/departments-list.js', () => ({ useDepartmentsList: () => [] }));
vi.mock('../../../shared/api/user-relations.js', () => ({
  useAssigneeTasks: () => ({ data: { items: [] }, isLoading: false }),
  useMemberProjects: () => ({ data: { items: [] }, isLoading: false }),
}));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ resetQueries: state.resetQueries }),
}));
vi.mock('../../../shared/chat/chat-queries.js', () => ({
  useDirectConversation: (_userId: string, options?: { enabled?: boolean }) => {
    state.directEnabled.push(options?.enabled ?? true);
    return { data: state.directData === undefined ? { id: 'conv-1' } : state.directData };
  },
}));
vi.mock('../../../shared/chat/conversation-pane.js', () => ({
  ConversationPane: () => <div>лента диалога</div>,
}));
vi.mock('./employee-profile-tab.js', () => ({
  EmployeeProfileTab: () => <div>поля профиля</div>,
}));
vi.mock('./employee-journal-tabs.js', () => ({
  EmployeeTasksTab: () => <div>журнал задач</div>,
  EmployeeProjectsTab: () => <div>журнал проектов</div>,
}));
vi.mock('../../../shared/chat/chat-side-panel.js', async () => {
  const { useState } = await import('react');
  return {
    CHAT_PANEL_W: 300,
    MIN_FEED_WITH_PANEL: 360,
    useChatSidePanel: () => {
      const [open, setOpen] = useState(false);
      return { open, toggle: () => setOpen((v) => !v), close: () => setOpen(false) };
    },
    ChatSidePanel: ({ open }: { open: boolean }) => (
      <div data-testid="chat-side-panel" data-open={String(open)} />
    ),
    ChatPanelToggle: ({ open, onToggle }: { open: boolean; onToggle: () => void }) => (
      <button type="button" aria-label="Панель беседы" data-open={String(open)} onClick={onToggle}>
        панель
      </button>
    ),
  };
});

beforeEach(() => {
  state.loading = false;
  state.directEnabled = [];
  useAuthStore.setState({
    user: { id: ME, email: 'me@nodus.by', displayName: 'Я Сам', permissions: [] },
  });
  (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

describe('EmployeeCard — анатомия #750', () => {
  it('профиль — постоянная левая зона, справа чат по умолчанию', () => {
    render(<EmployeeCard userId={OTHER} />);
    expect(screen.getByRole('region', { name: 'Профиль' })).not.toBeNull();
    expect(screen.getByText('поля профиля')).not.toBeNull();
    expect(screen.getByRole('tab', { name: /^Чат/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('лента диалога')).not.toBeNull();
    expect(screen.queryByText('журнал задач')).toBeNull();
  });

  it('скелетон пока данные не пришли (grid новой анатомии)', () => {
    state.loading = true;
    render(<EmployeeCard userId={OTHER} />);
    expect(screen.queryByRole('region', { name: 'Профиль' })).toBeNull();
  });

  it('журнал монтируется по клику, чат живёт скрытым', () => {
    render(<EmployeeCard userId={OTHER} />);
    fireEvent.click(screen.getByRole('tab', { name: /^Задачи/ }));
    expect(screen.getByText('журнал задач')).not.toBeNull();
    const chatPanel = screen.getByText('лента диалога').closest('[role="tabpanel"]');
    expect(chatPanel?.className).toContain('invisible');
    expect(chatPanel?.className).toContain('opacity-0');
    expect(chatPanel?.hasAttribute('inert')).toBe(true);
  });

  it('панель беседы: только на чате, состояние не сбрасывается при уходе на журнал', () => {
    render(<EmployeeCard userId={OTHER} />);
    const toggle = screen.getByRole('button', { name: 'Панель беседы' });
    fireEvent.click(toggle);
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-open')).toBe('true');

    fireEvent.click(screen.getByRole('tab', { name: /^Задачи/ }));
    expect(screen.queryByRole('button', { name: 'Панель беседы' })).toBeNull();
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-open')).toBe('false');

    fireEvent.click(screen.getByRole('tab', { name: /^Чат/ }));
    expect(screen.getByRole('button', { name: 'Панель беседы' }).getAttribute('data-open')).toBe(
      'true',
    );
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-open')).toBe('true');
  });

  it('своя карточка — первый раздел «Избранное»', () => {
    render(<EmployeeCard userId={ME} />);
    expect(screen.getByRole('tab', { name: 'Избранное' })).not.toBeNull();
    expect(screen.queryByRole('tab', { name: /^Чат/ })).toBeNull();
  });

  it('смена сотрудника в той же карточке возвращает вкладки к чату', () => {
    const { rerender } = render(<EmployeeCard userId={OTHER} />);
    fireEvent.click(screen.getByRole('tab', { name: /^Проекты/ }));
    expect(screen.getByRole('tab', { name: /^Проекты/ }).getAttribute('aria-selected')).toBe(
      'true',
    );

    rerender(<EmployeeCard userId={THIRD} />);
    expect(screen.getByRole('tab', { name: /^Чат/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('открытие из мессенджера: старт с «Задач», диалог — только после «Чата» (#972)', () => {
    stageEmployeeCardTab(OTHER, 'tasks');
    render(<EmployeeCard userId={OTHER} />);

    expect(screen.getByRole('tab', { name: /^Задачи/ }).getAttribute('aria-selected')).toBe('true');
    // Чат не монтировался — ленты диалога нет.
    expect(screen.queryByText('лента диалога')).toBeNull();
    // find-or-create молчит: профиль открыт, вкладку «Чат» никто не открывал.
    expect(state.directEnabled.at(-1)).toBe(false);

    fireEvent.click(screen.getByRole('tab', { name: /^Чат/ }));
    expect(state.directEnabled.at(-1)).toBe(true);
    expect(screen.getByText('лента диалога')).not.toBeNull();
  });

  it('StrictMode не теряет пристойку (двойной рендер карточки)', () => {
    stageEmployeeCardTab(OTHER, 'tasks');
    render(
      <StrictMode>
        <EmployeeCard userId={OTHER} />
      </StrictMode>,
    );
    expect(screen.getByRole('tab', { name: /^Задачи/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('уже открытая карточка переключается на «Задачи» по подписке (#972)', () => {
    render(<EmployeeCard userId={OTHER} />);
    expect(screen.getByRole('tab', { name: /^Чат/ }).getAttribute('aria-selected')).toBe('true');

    act(() => stageEmployeeCardTab(OTHER, 'tasks'));
    expect(screen.getByRole('tab', { name: /^Задачи/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('спящая (нижняя в стеке) карточка не съедает пристойку новой верхней (#972)', () => {
    const { rerender } = render(<EmployeeCard userId={OTHER} dormant />);
    act(() => stageEmployeeCardTab(OTHER, 'tasks'));
    // Нижняя карточка не подписана — пристойка ждёт новую верхнюю.
    expect(screen.getByRole('tab', { name: /^Чат/ }).getAttribute('aria-selected')).toBe('true');
    expect(state.directEnabled[0]).toBe(false);

    rerender(<EmployeeCard userId={OTHER} />);
    expect(screen.getByRole('tab', { name: /^Чат/ }).getAttribute('aria-selected')).toBe('true');

    // Проснувшаяся верхняя карточка подписана и реагирует на новый клик.
    act(() => stageEmployeeCardTab(OTHER, 'tasks'));
    expect(screen.getByRole('tab', { name: /^Задачи/ }).getAttribute('aria-selected')).toBe('true');

    // Повторный клик из группового чата возвращает на «Чат» (#1618).
    act(() => stageEmployeeCardTab(OTHER, 'chat'));
    expect(screen.getByRole('tab', { name: /^Чат/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('открытие из группового чата: сразу открывает «Чат» и запускает диалог (#1618)', () => {
    stageEmployeeCardTab(OTHER, 'chat');
    render(<EmployeeCard userId={OTHER} />);
    expect(screen.getByRole('tab', { name: /^Чат/ }).getAttribute('aria-selected')).toBe('true');
    expect(state.directEnabled.at(-1)).toBe(true);
    expect(screen.getByText('лента диалога')).not.toBeNull();
  });

  it('смена сотрудника берёт свежую пристойку (иначе — чат)', () => {
    const { rerender } = render(<EmployeeCard userId={OTHER} />);
    stageEmployeeCardTab(THIRD, 'tasks');

    rerender(<EmployeeCard userId={THIRD} />);
    expect(screen.getByRole('tab', { name: /^Задачи/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('после удаления direct-чата (data === null) показывает кнопку «Написать сообщение» и сбрасывает запрос через resetQueries (#1688)', () => {
    state.directData = null;
    state.resetQueries.mockClear();
    try {
      render(<EmployeeCard userId={OTHER} />);
      fireEvent.click(screen.getByRole('button', { name: /Написать сообщение/ }));
      expect(state.resetQueries).toHaveBeenCalledWith({
        queryKey: ['chat', 'conversations', 'direct', OTHER],
        exact: true,
      });
    } finally {
      state.directData = undefined;
    }
  });
});
