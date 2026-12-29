// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem, ProjectDetail } from '@nodus/contracts';

import { openProjectFolderViaBridge } from '../../../shared/lib/card-bridge.js';

vi.mock('../../../app/shell/card-header-actions.js', () => ({
  CardHeaderActionsPortal: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="header-actions-portal">{children}</div>
  ),
}));

vi.mock('../../../shared/chat/chat-side-panel.js', () => ({
  ChatPanelToggle: ({ open, onToggle }: { open: boolean; onToggle: () => void }) => (
    <button type="button" data-testid="chat-panel-toggle" aria-pressed={open} onClick={onToggle}>
      Инфо
    </button>
  ),
  ChatSidePanel: ({
    conversationId,
    copyLinkOverride,
    open,
    view = 'files',
    onClose,
    onOpenSearch,
    onSearchBack,
  }: {
    conversationId: string;
    copyLinkOverride?: string;
    open: boolean;
    view?: 'files' | 'search';
    onClose: () => void;
    onOpenSearch?: () => void;
    onSearchBack?: () => void;
  }) =>
    open || view === 'search' ? (
      <div
        data-testid="chat-side-panel"
        data-open={String(open)}
        data-view={view}
        data-conversation={conversationId}
        data-copy-link={copyLinkOverride ?? ''}
      >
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
          close-panel
        </button>
      </div>
    ) : null,
}));

vi.mock('./project-action-bar.js', () => ({
  ProjectHeaderActions: ({ project }: { project: ProjectDetail }) => (
    <span data-testid="project-header-actions">{project.name}</span>
  ),
}));

import { MobileProjectCard } from './mobile-project-card.js';

const project = { id: 'p-1', name: 'Демо-проект' } as ProjectDetail;
const conversation = { id: 'c-1', unreadCount: 2 } as ConversationListItem;

describe('MobileProjectCard', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('рендерит действия проекта в шапке и открывает инфо-панель на вкладке Канал', () => {
    render(
      <MobileProjectCard
        project={project}
        tabDefs={[
          { id: 'structure', label: 'Структура' },
          { id: 'channel', label: 'Канал', badge: 2 },
        ]}
        initialTab="structure"
        conversation={conversation}
        renderPanel={(tabId) => <div>Панель {tabId}</div>}
      />,
    );

    expect(screen.getByTestId('project-header-actions').textContent).toBe('Демо-проект');
    expect(screen.queryByTestId('chat-panel-toggle')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: /Канал/ }));
    const toggle = screen.getByTestId('chat-panel-toggle');
    expect(toggle).toBeTruthy();

    fireEvent.click(toggle);
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-open')).toBe('true');
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-copy-link')).toBe(
      `${window.location.origin}/projects?cards=project:${project.id}`,
    );
  });

  it('общий чат проекта: своя панель и поиск; смена вкладки/беседы сбрасывает поиск', () => {
    const chatConversation = { id: 'c-2', unreadCount: 1 } as ConversationListItem;
    render(
      <MobileProjectCard
        project={project}
        tabDefs={[
          { id: 'structure', label: 'Структура' },
          { id: 'channel', label: 'Канал', badge: 2 },
          { id: 'chat', label: 'Чат', badge: 1 },
        ]}
        initialTab="channel"
        conversation={conversation}
        chatConversation={chatConversation}
        renderPanel={(tabId) => <div>Панель {tabId}</div>}
      />,
    );

    // «Канал»: панель канала, поиск поверх открытой панели, «назад» к файлам.
    fireEvent.click(screen.getByTestId('chat-panel-toggle'));
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-conversation')).toBe('c-1');
    fireEvent.click(screen.getByRole('button', { name: 'search-row' }));
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-view')).toBe('search');
    fireEvent.click(screen.getByRole('button', { name: 'search-back' }));
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-view')).toBe('files');
    fireEvent.click(screen.getByRole('button', { name: 'close-panel' }));
    expect(screen.queryByTestId('chat-side-panel')).toBeNull();

    // «Чат»: панель следует за общим чатом проекта.
    fireEvent.click(screen.getByRole('tab', { name: /Чат/ }));
    fireEvent.click(screen.getByTestId('chat-panel-toggle'));
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-conversation')).toBe('c-2');
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-view')).toBe('files');
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-copy-link')).toBe(
      `${window.location.origin}/projects?cards=project:${project.id}`,
    );

    // Уход на «Структуру»: тоггла и панели нет, а возврат на «Чат» не открывает её самопроизвольно.
    fireEvent.click(screen.getByRole('tab', { name: /Структура/ }));
    expect(screen.queryByTestId('chat-panel-toggle')).toBeNull();
    expect(screen.queryByTestId('chat-side-panel')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /Чат/ }));
    expect(screen.queryByTestId('chat-side-panel')).toBeNull();
  });

  it('переход к папке через openProjectFolderViaBridge переключает мобильную карточку на Структура', () => {
    render(
      <MobileProjectCard
        project={project}
        tabDefs={[
          { id: 'structure', label: 'Структура' },
          { id: 'channel', label: 'Канал', badge: 2 },
        ]}
        initialTab="channel"
        conversation={conversation}
        renderPanel={(tabId) => <div>Панель {tabId}</div>}
      />,
    );

    expect(screen.getByRole('tab', { name: /Канал/ }).getAttribute('aria-selected')).toBe('true');

    act(() => {
      openProjectFolderViaBridge(project.id, 'node-99');
    });

    expect(screen.getByRole('tab', { name: /Структура/ }).getAttribute('aria-selected')).toBe(
      'true',
    );
  });
});
