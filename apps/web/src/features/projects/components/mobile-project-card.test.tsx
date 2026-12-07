// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem, ProjectDetail } from '@nodus/contracts';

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
  ChatSidePanel: ({ open }: { open: boolean }) => (
    <div data-testid="chat-side-panel" data-open={String(open)} />
  ),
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
  });
});
