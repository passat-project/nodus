// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectDetail } from '@nodus/contracts';

const h = vi.hoisted(() => ({ rowWidth: 1500, mobile: false }));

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
  myMembership: { manager: true, assistant: false, participant: true, observer: false },
} as unknown as ProjectDetail;

vi.mock('../../../shared/ui/use-element-width.js', () => ({
  useElementWidth: () => h.rowWidth,
}));
vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => h.mobile,
  isMobileViewport: () => h.mobile,
}));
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
  useProjectConversation: () => ({
    data: { id: 'conv-ch', type: 'project_channel', membersCount: 2 },
  }),
}));
vi.mock('../../../shared/chat/project-space-queries.js', () => ({
  useProjectChatConversation: () => ({ data: undefined }),
}));
vi.mock('../../../shared/chat/chat-side-panel.js', () => ({
  ChatPanelToggle: ({ open, onToggle }: { open: boolean; onToggle: () => void }) => (
    <button type="button" data-testid="panel-toggle" data-open={String(open)} onClick={onToggle} />
  ),
  ChatSidePanel: ({
    open,
    instantClose,
    copyLinkOverride,
  }: {
    open: boolean;
    instantClose?: boolean;
    copyLinkOverride?: string;
  }) => (
    <div
      data-testid="card-panel"
      data-open={String(open)}
      data-instant={String(Boolean(instantClose))}
      data-copy-link={copyLinkOverride ?? ''}
    />
  ),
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
vi.mock('./project-members-tab.js', () => ({ ProjectMembersTab: () => null }));
vi.mock('./project-history-tab.js', () => ({ ProjectHistoryTab: () => null }));
vi.mock('./project-channel-tab.js', () => ({
  ProjectChannelTab: ({
    channelThreadId,
    onChannelThreadChange,
  }: {
    channelThreadId: string | null;
    onChannelThreadChange: (threadId: string | null) => void;
  }) => (
    <div data-testid="channel-tab" data-thread={channelThreadId ?? ''}>
      <button
        type="button"
        data-testid="open-thread"
        onClick={() => onChannelThreadChange('root-1')}
      />
    </div>
  ),
}));
vi.mock('../../../shared/views/list-ext/saved-views-api.js', () => ({
  useProjectSavedViews: () => ({ data: [] }),
  useCatalogSavedViews: () => ({ data: [], isSuccess: false }),
  useCreateSavedView: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteSavedView: () => ({ mutate: vi.fn() }),
}));
vi.mock('../../../shared/card-tabs/use-project-report-options.js', () => ({
  useProjectReportOptions: () => ({ data: [], isSuccess: false }),
}));

import { CardHeaderActionsContext } from '../../../app/shell/card-header-actions.js';
import { useUiPrefsStore } from '../../../shared/preferences/ui-prefs-store.js';
import { ProjectCard } from './project-card.js';

function renderCard() {
  return render(
    <CardHeaderActionsContext.Provider value={document.body}>
      <ProjectCard projectId="p1" />
    </CardHeaderActionsContext.Provider>,
  );
}

function openChannelTab() {
  fireEvent.click(screen.getByRole('tab', { name: /Канал/ }));
}

function cardPanelState() {
  const panel = screen.getByTestId('card-panel');
  return {
    open: panel.getAttribute('data-open') === 'true',
    instant: panel.getAttribute('data-instant') === 'true',
  };
}

function channelThread() {
  return screen.getByTestId('channel-tab').getAttribute('data-thread');
}

beforeEach(() => {
  h.rowWidth = 1500;
  h.mobile = false;
  useUiPrefsStore.setState({ personal: {}, company: {} });
});

afterEach(() => {
  cleanup();
  useUiPrefsStore.setState({ personal: {}, company: {} });
});

describe('ProjectCard — канал и панель «О канале» (#1842)', () => {
  it('широкий хост: тред и панель открыты одновременно', () => {
    renderCard();
    openChannelTab();
    fireEvent.click(screen.getByTestId('open-thread'));
    fireEvent.click(screen.getByTestId('panel-toggle'));

    expect(cardPanelState()).toMatchObject({ open: true });
    expect(channelThread()).toBe('root-1');
    expect(screen.getByTestId('card-panel').getAttribute('data-copy-link')).toBe(
      `${window.location.origin}/projects?cards=project:p1`,
    );
  });

  it('узкий хост: открытие панели закрывает тред', () => {
    h.rowWidth = 1300;
    renderCard();
    openChannelTab();
    fireEvent.click(screen.getByTestId('open-thread'));
    fireEvent.click(screen.getByTestId('panel-toggle'));

    expect(cardPanelState()).toMatchObject({ open: true });
    expect(channelThread()).toBe('');
  });

  it('узкий хост: открытие треда закрывает панель мгновенно', () => {
    h.rowWidth = 1300;
    renderCard();
    openChannelTab();
    fireEvent.click(screen.getByTestId('panel-toggle'));
    fireEvent.click(screen.getByTestId('open-thread'));

    expect(cardPanelState()).toMatchObject({ open: false, instant: true });
    expect(channelThread()).toBe('root-1');
  });

  it('сужение окна закрывает тред, оставляя панель', () => {
    h.rowWidth = 1500;
    const view = renderCard();
    openChannelTab();
    fireEvent.click(screen.getByTestId('open-thread'));
    fireEvent.click(screen.getByTestId('panel-toggle'));
    expect(channelThread()).toBe('root-1');

    h.rowWidth = 1300;
    view.rerender(
      <CardHeaderActionsContext.Provider value={document.body}>
        <ProjectCard projectId="p1" />
      </CardHeaderActionsContext.Provider>,
    );

    expect(cardPanelState()).toMatchObject({ open: true });
    expect(channelThread()).toBe('');
  });
});
