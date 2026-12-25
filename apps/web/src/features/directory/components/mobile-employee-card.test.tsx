// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ui,
  type ProjectListItem,
  type TaskListItem,
  type UserCard,
  type UserListItem,
} from '@nodus/contracts';

vi.mock('../../../shared/chat/chat-side-panel.js', () => ({
  ChatPanelToggle: ({ open, onToggle }: { open?: boolean; onToggle: () => void }) => (
    <button type="button" aria-pressed={open} onClick={onToggle}>
      toggle-info
    </button>
  ),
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
  }) =>
    open || view === 'search' ? (
      <div data-testid="emp-chat-info" data-view={view}>
        {view === 'files' && onOpenSearch ? (
          <button type="button" onClick={onOpenSearch}>
            search-row
          </button>
        ) : null}
        {view === 'search' && onSearchBack ? (
          <button type="button" onClick={onSearchBack}>
            search-back
          </button>
        ) : null}
        <button type="button" onClick={onClose}>
          close-info
        </button>
      </div>
    ) : null,
}));
vi.mock('./employee-actions-menu.js', () => ({
  EmployeeActionsMenu: ({ onEdit }: { onEdit?: () => void }) =>
    onEdit ? (
      <button type="button" onClick={onEdit}>
        edit-profile
      </button>
    ) : null,
}));
vi.mock('./employee-profile-tab.js', () => ({
  EmployeeProfileTab: () => <div data-testid="emp-profile" />,
}));
vi.mock('./employee-profile-dialog.js', () => ({
  EmployeeProfileDialog: ({ open }: { open: boolean }) =>
    open ? <div data-testid="emp-edit-dialog" /> : null,
}));
vi.mock('./employee-journal-tabs.js', () => ({
  EmployeeTasksTab: () => <div data-testid="emp-tasks" />,
  EmployeeProjectsTab: () => <div data-testid="emp-projects" />,
}));
vi.mock('./invited-card-panel.js', () => ({
  InvitedCardPanel: () => <div data-testid="emp-invited" />,
}));

import { MobileEmployeeCard } from './mobile-employee-card.js';

const baseCard = {
  id: 'u-1',
  status: 'active',
  mobilePhone: '+375 (29) 111-22-33',
  email: 'ivanov@nodus.by',
} as unknown as UserCard;

const listItem = { id: 'u-1' } as unknown as UserListItem;

/** Тесты мобильной карточки сотрудника (#1283). */
describe('MobileEmployeeCard', () => {
  afterEach(cleanup);

  it('рендерит быстрые кнопки tel:/mailto:, переключает вкладки и открывает диалог редактирования', () => {
    const onEnsureChatLoaded = vi.fn();
    render(
      <MobileEmployeeCard
        card={baseCard}
        listItem={listItem}
        users={[listItem]}
        manager={undefined}
        subordinates={[]}
        deputyIds={new Set()}
        presenceStatus="online"
        isOwnCard={false}
        canManage
        tasks={[{ id: 't-1' } as unknown as TaskListItem]}
        projects={[{ id: 'p-1' } as unknown as ProjectListItem]}
        directConversationId="conv-1"
        chat={<div data-testid="emp-chat" />}
        onEnsureChatLoaded={onEnsureChatLoaded}
        onCreateTask={vi.fn()}
        onCloseCard={vi.fn()}
      />,
    );

    expect(screen.getByTestId('emp-profile')).toBeTruthy();
    const callLink = screen.getByRole('link', { name: ui.mobile.card.call });
    expect(callLink.getAttribute('href')).toBe('tel:+375291112233');
    const mailLink = screen.getByRole('link', { name: ui.mobile.card.writeEmail });
    expect(mailLink.getAttribute('href')).toBe('mailto:ivanov@nodus.by');

    // Редактирование профиля
    fireEvent.click(screen.getByRole('button', { name: 'edit-profile' }));
    expect(screen.getByTestId('emp-edit-dialog')).toBeTruthy();

    // Кнопка «Написать» переводит в чат и запускает ленивую загрузку диалога
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.card.writeMessage }));
    expect(onEnsureChatLoaded).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('emp-chat')).toBeTruthy();

    // Панель «О беседе»
    fireEvent.click(screen.getByRole('button', { name: 'toggle-info' }));
    expect(screen.getByTestId('emp-chat-info')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'close-info' }));
    expect(screen.queryByTestId('emp-chat-info')).toBeNull();

    // Вкладки «Задачи» и «Проекты»
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(ui.mobile.card.employeeTabTasks) }));
    expect(screen.getByTestId('emp-tasks')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('tab', { name: new RegExp(ui.mobile.card.employeeTabProjects) }),
    );
    expect(screen.getByTestId('emp-projects')).toBeTruthy();
  });

  it('в мобильной панели «О чате» есть строка поиска: открывает полноэкранный поиск, «назад» возвращает к файлам', () => {
    render(
      <MobileEmployeeCard
        card={baseCard}
        listItem={listItem}
        users={[listItem]}
        manager={undefined}
        subordinates={[]}
        deputyIds={new Set()}
        presenceStatus="online"
        isOwnCard={false}
        canManage={false}
        tasks={[]}
        projects={[]}
        directConversationId="conv-1"
        chat={<div data-testid="emp-chat" />}
        onEnsureChatLoaded={vi.fn()}
        onCreateTask={vi.fn()}
        onCloseCard={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(ui.mobile.card.employeeTabChat) }));
    fireEvent.click(screen.getByRole('button', { name: 'toggle-info' }));
    expect(screen.getByTestId('emp-chat-info').getAttribute('data-view')).toBe('files');

    const searchRow = screen.getByRole('button', { name: 'search-row' });
    expect(searchRow).toBeTruthy();
    fireEvent.click(searchRow);
    expect(screen.getByTestId('emp-chat-info').getAttribute('data-view')).toBe('search');

    fireEvent.click(screen.getByRole('button', { name: 'search-back' }));
    expect(screen.getByTestId('emp-chat-info').getAttribute('data-view')).toBe('files');

    // Крестик в поиске/панели закрывает колонку и сбрасывает поиск.
    fireEvent.click(screen.getByRole('button', { name: 'search-row' }));
    fireEvent.click(screen.getByRole('button', { name: 'close-info' }));
    expect(screen.queryByTestId('emp-chat-info')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'toggle-info' }));
    expect(screen.getByTestId('emp-chat-info').getAttribute('data-view')).toBe('files');
  });

  it('внешний переход externalNav на другую вкладку закрывает открытую панель поиска/«О чате»', () => {
    const props = {
      card: baseCard,
      listItem,
      users: [listItem],
      manager: undefined,
      subordinates: [],
      deputyIds: new Set<string>(),
      presenceStatus: 'online' as const,
      isOwnCard: false,
      canManage: false,
      tasks: [],
      projects: [],
      directConversationId: 'conv-1',
      chat: <div data-testid="emp-chat" />,
      onEnsureChatLoaded: vi.fn(),
      onCreateTask: vi.fn(),
      onCloseCard: vi.fn(),
    };
    const { rerender } = render(
      <MobileEmployeeCard {...props} externalNav={{ tab: 'chat', seq: 1 }} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'toggle-info' }));
    fireEvent.click(screen.getByRole('button', { name: 'search-row' }));
    expect(screen.getByTestId('emp-chat-info')).toBeTruthy();

    rerender(<MobileEmployeeCard {...props} externalNav={{ tab: 'tasks', seq: 2 }} />);
    expect(screen.queryByTestId('emp-chat-info')).toBeNull();
  });

  it('в собственном профиле скрывает кнопки «Написать» и «Позвонить» (#1283)', () => {
    render(
      <MobileEmployeeCard
        card={baseCard}
        listItem={listItem}
        users={[listItem]}
        manager={undefined}
        subordinates={[]}
        deputyIds={new Set()}
        presenceStatus="online"
        isOwnCard
        canManage={false}
        tasks={[]}
        projects={[]}
        chat={null}
        onEnsureChatLoaded={vi.fn()}
        onCreateTask={vi.fn()}
        onCloseCard={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: ui.mobile.card.writeMessage })).toBeNull();
    expect(screen.queryByRole('link', { name: ui.mobile.card.call })).toBeNull();
  });

  it('для приглашённого сотрудника оставляет только вкладку «Профиль»', () => {
    render(
      <MobileEmployeeCard
        card={{ ...baseCard, status: 'invited', mobilePhone: null }}
        listItem={listItem}
        users={[listItem]}
        manager={undefined}
        subordinates={[]}
        deputyIds={new Set()}
        presenceStatus="offline"
        isOwnCard={false}
        canManage={false}
        tasks={[]}
        projects={[]}
        chat={null}
        onEnsureChatLoaded={vi.fn()}
        onCreateTask={vi.fn()}
        onCloseCard={vi.fn()}
      />,
    );

    expect(screen.getAllByRole('tab')).toHaveLength(1);
  });

  it('при переходе из группового/личного чата открывает целевую вкладку (#1618)', () => {
    const { rerender } = render(
      <MobileEmployeeCard
        card={baseCard}
        listItem={listItem}
        users={[listItem]}
        manager={undefined}
        subordinates={[]}
        deputyIds={new Set()}
        presenceStatus="online"
        isOwnCard={false}
        canManage={false}
        tasks={[]}
        projects={[]}
        externalNav={{ tab: 'chat', seq: 0 }}
        chat={<div data-testid="emp-chat" />}
        onEnsureChatLoaded={vi.fn()}
        onCreateTask={vi.fn()}
        onCloseCard={vi.fn()}
      />,
    );
    expect(screen.getByTestId('emp-chat')).toBeTruthy();

    rerender(
      <MobileEmployeeCard
        card={baseCard}
        listItem={listItem}
        users={[listItem]}
        manager={undefined}
        subordinates={[]}
        deputyIds={new Set()}
        presenceStatus="online"
        isOwnCard={false}
        canManage={false}
        tasks={[]}
        projects={[]}
        externalNav={{ tab: 'tasks', seq: 1 }}
        chat={<div data-testid="emp-chat" />}
        onEnsureChatLoaded={vi.fn()}
        onCreateTask={vi.fn()}
        onCloseCard={vi.fn()}
      />,
    );
    expect(screen.getByTestId('emp-tasks')).toBeTruthy();
  });
});
