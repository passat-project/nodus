// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type UserCard, type UserListItem } from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import { EmployeeCard } from './employee-card.js';

/** Поиск по сообщениям в чате карточки сотрудника (#1846). */

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const THIRD = '33333333-3333-4333-8333-333333333333';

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
    data: id === THIRD ? OTHER_CARD : CARD,
    isLoading: false,
    isError: false,
  }),
  useUsersList: () => ({ data: { items: USERS } }),
  usePositions: () => ({ data: [] }),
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
  useQueryClient: () => ({ resetQueries: vi.fn() }),
}));
vi.mock('../../../shared/chat/chat-queries.js', () => ({
  useDirectConversation: () => ({ data: { id: 'conv-1' } }),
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
  const actual = await import('../../../shared/chat/chat-panel-toggle.js');
  return {
    ...actual,
    CHAT_PANEL_W: 300,
    MIN_FEED_WITH_PANEL: 360,
    ChatSidePanel: ({
      open,
      view = 'files',
      onClose,
      onOpenSearch,
      onSearchBack,
    }: {
      open: boolean;
      view?: 'files' | 'search';
      onClose: () => void;
      onOpenSearch?: () => void;
      onSearchBack?: () => void;
    }) => (
      <div data-testid="chat-side-panel" data-open={String(open)} data-view={view}>
        {view === 'files' && onOpenSearch ? (
          <button type="button" onClick={onOpenSearch}>
            search-row
          </button>
        ) : null}
        {view === 'search' && open && onSearchBack ? (
          <button type="button" onClick={onSearchBack}>
            search-back
          </button>
        ) : null}
        <button type="button" onClick={onClose}>
          panel-close
        </button>
      </div>
    ),
  };
});

beforeEach(() => {
  useAuthStore.setState({
    user: { id: ME, email: 'me@nodus.by', displayName: 'Я Сам', permissions: [] },
  });
});

afterEach(cleanup);

describe('EmployeeCard — поиск по сообщениям в чате (#1846)', () => {
  it('лупа открывает поиск, тоггл «О чате» возвращает к файлам, «назад» и крестик работают', () => {
    render(<EmployeeCard userId={OTHER} />);
    const search = () => screen.getByRole('button', { name: ui.chat.searchMessages });
    const panel = () => screen.getByTestId('chat-side-panel');

    // Standalone-поиск при закрытой «О чате»: колонка поиска открыта, базовая — нет.
    fireEvent.click(search());
    expect(panel().getAttribute('data-view')).toBe('search');
    expect(panel().getAttribute('data-open')).toBe('false');

    // Тоггл «О чате» из поиска возвращает к файлам (а не закрывает панель).
    fireEvent.click(screen.getByRole('button', { name: ui.chat.panelTitle }));
    expect(panel().getAttribute('data-view')).toBe('files');
    expect(panel().getAttribute('data-open')).toBe('true');

    // Поиск поверх открытой «О чате»: «назад» возвращает к файлам.
    fireEvent.click(search());
    expect(panel().getAttribute('data-view')).toBe('search');
    expect(panel().getAttribute('data-open')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'search-back' }));
    expect(panel().getAttribute('data-view')).toBe('files');
    expect(panel().getAttribute('data-open')).toBe('true');

    // Крестик закрывает колонку и сбрасывает поиск.
    fireEvent.click(search());
    fireEvent.click(screen.getByRole('button', { name: 'panel-close' }));
    expect(panel().getAttribute('data-view')).toBe('files');
    expect(panel().getAttribute('data-open')).toBe('false');
  });

  it('смена сотрудника в той же карточке сбрасывает вид поиска', () => {
    const { rerender } = render(<EmployeeCard userId={OTHER} />);
    fireEvent.click(screen.getByRole('button', { name: ui.chat.searchMessages }));
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-view')).toBe('search');

    rerender(<EmployeeCard userId={THIRD} />);
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-view')).toBe('files');
  });
});
