// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CardHeaderActionsContext } from '../../../app/shell/card-header-actions.js';
import { openProjectFolderViaBridge } from '../../../shared/lib/card-bridge.js';
import { useUiPrefsStore } from '../../../shared/preferences/ui-prefs-store.js';
import { ui } from '@nodus/contracts';

const chatData = vi.hoisted(() => ({
  channel: undefined as { id: string; type: string } | undefined,
  chat: undefined as { id: string; type: string } | undefined,
}));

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
  useProjectConversation: () => ({ data: chatData.channel }),
}));
vi.mock('../../../shared/chat/project-space-queries.js', () => ({
  useProjectChatConversation: () => ({ data: chatData.chat }),
}));
vi.mock('../../../shared/chat/chat-side-panel.js', () => ({
  ChatPanelToggle: ({ open, onToggle }: { open: boolean; onToggle: () => void }) => (
    <button type="button" aria-label="Панель беседы" data-open={String(open)} onClick={onToggle}>
      панель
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
        data-conversation={conversationId}
        data-copy-link={copyLinkOverride ?? ''}
        data-open={String(open)}
        data-view={view}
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
vi.mock('./project-general-chat-tab.js', () => ({ ProjectGeneralChatTab: () => null }));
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
  chatData.channel = undefined;
  chatData.chat = undefined;
});

describe('ProjectCard: «О проекте» и системная раскладка', () => {
  it('по умолчанию две области: «О проекте» слева, остальные вкладки справа', async () => {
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
    expect(await screen.findByText('Структура — содержимое')).not.toBeNull();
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

  it('лупа в «Чате» и «Канале» открывает поиск в панели, смена беседы сбрасывает поиск', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
    chatData.channel = { id: 'conv-channel', type: 'project_channel' };
    chatData.chat = { id: 'conv-chat', type: 'project_chat' };
    render(
      <CardHeaderActionsContext.Provider value={document.body}>
        <ProjectCard projectId="p1" />
      </CardHeaderActionsContext.Provider>,
    );

    // Активная вкладка «Чат»: лупа и тоггл в слоте действий; поиск standalone.
    fireEvent.click(screen.getByRole('tab', { name: /^Чат/ }));
    fireEvent.click(screen.getByRole('button', { name: ui.chat.searchMessages }));
    let panel = screen.getByTestId('chat-side-panel');
    expect(panel.getAttribute('data-conversation')).toBe('conv-chat');
    expect(panel.getAttribute('data-view')).toBe('search');
    expect(panel.getAttribute('data-open')).toBe('false');
    expect(panel.getAttribute('data-copy-link')).toBe(
      `${window.location.origin}/projects?cards=project:p1`,
    );

    // Крестик закрывает standalone-поиск и сбрасывает вид.
    fireEvent.click(screen.getByRole('button', { name: 'close-panel' }));
    expect(screen.queryByTestId('chat-side-panel')).toBeNull();

    // «О чате» открывает файлы; поиск поверх — «назад» возвращает к файлам.
    fireEvent.click(screen.getByRole('button', { name: 'Панель беседы' }));
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-view')).toBe('files');
    fireEvent.click(screen.getByRole('button', { name: ui.chat.searchMessages }));
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-view')).toBe('search');
    fireEvent.click(screen.getByRole('button', { name: 'search-back' }));
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-view')).toBe('files');

    // Смена беседы (вкладка «Канал») сбрасывает поиск к файлам, панель остаётся
    // открытой и следует за новой беседой.
    fireEvent.click(screen.getByRole('button', { name: ui.chat.searchMessages }));
    fireEvent.click(screen.getByRole('tab', { name: /^Канал/ }));
    panel = screen.getByTestId('chat-side-panel');
    expect(panel.getAttribute('data-conversation')).toBe('conv-channel');
    expect(panel.getAttribute('data-view')).toBe('files');
    expect(panel.getAttribute('data-open')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: ui.chat.searchMessages }));
    panel = screen.getByTestId('chat-side-panel');
    expect(panel.getAttribute('data-conversation')).toBe('conv-channel');
    expect(panel.getAttribute('data-view')).toBe('search');
  });

  it('у не-участника проекта (беседы не загружены) лупа и тоггл панели скрыты', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
    render(
      <CardHeaderActionsContext.Provider value={document.body}>
        <ProjectCard projectId="p1" />
      </CardHeaderActionsContext.Provider>,
    );
    fireEvent.click(screen.getByRole('tab', { name: /^Чат/ }));
    expect(screen.queryByRole('button', { name: ui.chat.searchMessages })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Панель беседы' })).toBeNull();
  });

  it('в split-режиме («Канал» и «Чат» одновременно) лупа открывает поиск именно по своей беседе и подсвечивается только у владельца', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1400);
    chatData.channel = { id: 'conv-channel', type: 'project_channel' };
    chatData.chat = { id: 'conv-chat', type: 'project_chat' };
    useUiPrefsStore.setState({
      personal: {
        cardTabs: {
          project: {
            version: 1,
            groups: [
              { tabs: ['channel'], active: 'channel' },
              { tabs: ['chat'], active: 'chat' },
            ],
            panelOpen: false,
          },
        },
      },
      company: {},
    });
    render(
      <CardHeaderActionsContext.Provider value={document.body}>
        <ProjectCard projectId="p1" />
      </CardHeaderActionsContext.Provider>,
    );

    const searchButtons = screen.getAllByRole('button', { name: ui.chat.searchMessages });
    expect(searchButtons).toHaveLength(2);

    // Кликаем по лупе в левой области («Канал»): панель открывает поиск именно по каналу.
    fireEvent.click(searchButtons[0]!);
    const panel = screen.getByTestId('chat-side-panel');
    expect(panel.getAttribute('data-conversation')).toBe('conv-channel');
    expect(panel.getAttribute('data-view')).toBe('search');
    expect(searchButtons[0]!.className).toContain('text-foreground');
    expect(searchButtons[1]!.className).toContain('text-muted-foreground');

    // Кликаем по лупе в правой области («Чат»): поиск переключается на общий чат.
    fireEvent.click(searchButtons[1]!);
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-conversation')).toBe(
      'conv-chat',
    );
    expect(screen.getByTestId('chat-side-panel').getAttribute('data-view')).toBe('search');
    expect(searchButtons[0]!.className).toContain('text-muted-foreground');
    expect(searchButtons[1]!.className).toContain('text-foreground');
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
