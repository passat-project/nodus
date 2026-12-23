// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CardHeaderActionsContext } from '../../../app/shell/card-header-actions.js';
import { openProjectFolderViaBridge } from '../../../shared/lib/card-bridge.js';
import { useUiPrefsStore } from '../../../shared/preferences/ui-prefs-store.js';

const PROJECT = {
  id: 'p1',
  code: '2026-42',
  name: 'Проект',
  color: 'blue',
  status: 'active',
  workflowId: 'wf-1',
  stage: { id: 's1', name: 'Подготовка', order: 0, systemState: 'active', color: 'info' },
  archivedAt: null,
  access: {
    canManage: true,
    canMakeSecret: false,
    canTransfer: false,
    canJoin: false,
    canLeave: false,
    canArchive: false,
    canUnarchive: false,
  },
  myMembership: { manager: true, assistant: false, participant: true },
};

vi.mock('../api/projects-api.js', () => ({
  useProjectDetail: () => ({ data: PROJECT, isLoading: false }),
}));
vi.mock('../../../shared/api/read-entity-notifications.js', () => ({
  useReadEntityNotifications: () => undefined,
}));
vi.mock('../api/mark-project-viewed.js', () => ({
  useMarkProjectViewed: () => undefined,
}));
vi.mock('../../../shared/chat/chat-queries.js', () => ({
  useProjectConversation: () => ({ data: undefined }),
}));
vi.mock('../../../shared/chat/project-space-queries.js', () => ({
  useProjectChatConversation: () => ({ data: undefined }),
}));
vi.mock('./project-action-bar.js', () => ({
  ProjectHeaderActions: ({ layout }: { layout?: ReactNode }) => <>{layout}</>,
}));
vi.mock('./project-about-panel.js', () => ({
  ProjectAboutPanel: () => <div>О проекте — содержимое</div>,
}));
vi.mock('../structure/components/structure-tab.js', () => ({
  StructureTab: () => <div>Структура — содержимое</div>,
}));
vi.mock('./project-tasks-tab.js', () => ({ ProjectTasksTab: () => null }));
vi.mock('./project-channel-tab.js', () => ({ ProjectChannelTab: () => null }));
vi.mock('./project-members-tab.js', () => ({ ProjectMembersTab: () => null }));
vi.mock('./project-history-tab.js', () => ({ ProjectHistoryTab: () => null }));
// #435: динамические вкладки-списки — виды рамки проекта (реестр пуст).
vi.mock('../../../shared/views/list-ext/saved-views-api.js', () => ({
  useProjectSavedViews: () => ({ data: [] }),
  useCatalogSavedViews: () => ({ data: [], isSuccess: false }),
  useCreateSavedView: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteSavedView: () => ({ mutate: vi.fn() }),
}));
vi.mock('../../../shared/card-tabs/use-project-report-options.js', () => ({
  useProjectReportOptions: () => ({ data: [], isSuccess: false }),
}));

const { ProjectCard } = await import('./project-card.js');

/** Карточка проекта (#735): вся карточка — области вкладок; «О проекте» —
 *  обычная вкладка после «Задач»; кнопка раскладки — в шапке карточки. */
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useUiPrefsStore.setState({ personal: {}, company: {} });
});

describe('ProjectCard: «О проекте» и системная раскладка', () => {
  it('по умолчанию две области: «О проекте» слева, остальные вкладки справа', () => {
    // jsdom не считает layout: даём карточке реальную ширину, иначе solver
    // derived-сворачивает вторую область и обе полосы сливаются.
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
    render(
      <CardHeaderActionsContext.Provider value={document.body}>
        <ProjectCard projectId="p1" />
      </CardHeaderActionsContext.Provider>,
    );
    const [left, right] = screen.getAllByRole('tablist');
    expect(left?.getAttribute('aria-label')).toBe('Вкладки проекта');
    expect(
      [...(left?.querySelectorAll('[role="tab"]') ?? [])].map((tab) => tab.textContent?.trim()),
    ).toEqual(['О проекте']);
    expect(
      [...(right?.querySelectorAll('[role="tab"]') ?? [])].map((tab) => tab.textContent?.trim()),
    ).toEqual(['Структура', 'Задачи', 'Чат', 'Канал', 'Участники', 'История']);
    expect(left?.querySelector('[aria-selected="true"]')?.textContent?.trim()).toBe('О проекте');
    expect(right?.querySelector('[aria-selected="true"]')?.textContent?.trim()).toBe('Структура');
    // Обе области показывают свою активную вкладку (это не статичная панель).
    expect(screen.getByText('О проекте — содержимое')).not.toBeNull();
    expect(screen.getByText('Структура — содержимое')).not.toBeNull();
  });

  it('«О проекте» открывается вкладкой, кнопка раскладки — в шапке', () => {
    render(
      <CardHeaderActionsContext.Provider value={document.body}>
        <ProjectCard projectId="p1" />
      </CardHeaderActionsContext.Provider>,
    );
    fireEvent.click(screen.getByRole('tab', { name: /О проекте/ }));
    expect(screen.getByText('О проекте — содержимое')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Соединить области' })).not.toBeNull();
  });

  it('переход к папке через openProjectFolderViaBridge переключает открытую карточку на вкладку Структура', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
    render(
      <CardHeaderActionsContext.Provider value={document.body}>
        <ProjectCard projectId="p1" />
      </CardHeaderActionsContext.Provider>,
    );
    fireEvent.click(screen.getByRole('tab', { name: /Задачи/ }));
    const [, right] = screen.getAllByRole('tablist');
    expect(right?.querySelector('[aria-selected="true"]')?.textContent?.trim()).toBe('Задачи');

    act(() => {
      openProjectFolderViaBridge('p1', 'node-42');
    });
    expect(right?.querySelector('[aria-selected="true"]')?.textContent?.trim()).toBe('Структура');
  });
});
