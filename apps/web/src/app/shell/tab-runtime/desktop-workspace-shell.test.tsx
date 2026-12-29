// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { usePortalTabsStore } from '../../../features/portal-tabs/model/tabs-store.js';
import {
  openCardViaBridge,
  openKbPageViaBridge,
  openKbSpaceViaBridge,
  replaceTopMessengerCard,
} from '../../../shared/lib/card-bridge.js';
import {
  openConversationFromPush as openConvBridge,
  openExternalPortalUrl as openExtBridge,
  openInNewTab,
  requestClosePortalTab,
  requestReloadActivePortalTab,
  setPortalTabTitle,
} from '../../../shared/lib/tab-bridge.js';
import { isTabMounted, TabContextProvider } from '../../../shared/lib/tab-context.js';
import { clearAllTabDirtyAndDispose, setTabDirty } from '../../../shared/lib/tab-dirty-registry.js';
import { getActiveTabIdForStores } from '../../../shared/lib/tab-scoped-store.js';
import { clearAllTabRouters } from './desktop-tabs-runtime.js';
import { TabErrorScreen, TabNotFoundScreen } from './tab-screens.js';

const mockRouterNavigate = vi.fn();

vi.mock('@tanstack/react-router', async (orig) => {
  const actual = await orig<typeof import('@tanstack/react-router')>();
  return {
    ...actual,
    RouterProvider: ({ router }: { router: { state: { location: { pathname: string } } } }) => (
      <div data-testid="mock-tab-router">{router.state.location.pathname}</div>
    ),
    useRouter: () => ({ navigate: mockRouterNavigate }),
    Outlet: () => <div data-testid="tab-outlet" />,
  };
});

vi.mock('../../router-routes.js', () => ({
  getShellValidationRouter: () => ({}),
  buildShellChildRoutes: () => [],
}));
vi.mock('../../page-imports.js', () => ({ PAGE_IMPORTS: {} }));
vi.mock('../../../features/portal-tabs/model/use-tabs-controller.js', () => ({
  useTabsController: () => undefined,
}));
vi.mock('../../../features/assistant/components/assistant-entry.js', () => ({
  useAssistantHotkey: () => undefined,
}));
vi.mock('../../../features/notifications/components/notification-toasts.js', () => ({
  NotificationToasts: () => null,
}));
vi.mock('../../../features/notifications/model/use-notification-sink.js', () => ({
  useNotificationSink: () => undefined,
}));
vi.mock('../../../features/portal-update/model/use-portal-update.js', () => ({
  usePortalUpdate: () => undefined,
}));
vi.mock('../../../features/search/components/search-command.js', () => ({
  SearchCommand: () => null,
}));
vi.mock('../../../features/search/model/search-session.js', () => ({
  startSearchSession: () => undefined,
}));
vi.mock('../../../features/settings/components/file-servers-sync.js', () => ({
  FileServersSync: () => null,
}));
vi.mock('../../../features/tasks/model/timer-widget-bridge.js', () => ({
  useTimerWidgetBridge: () => undefined,
}));
vi.mock('../../../features/whats-new/model/use-whats-new-auto-open.js', () => ({
  useWhatsNewAutoOpen: () => undefined,
}));
vi.mock('../../../features/notifications/model/notifications-session.js', () => ({
  startNotificationsSession: () => undefined,
}));
vi.mock('../../../shared/absences/use-absence-status-sync.js', () => ({
  useAbsenceStatusSync: () => undefined,
}));
vi.mock('../../../shared/attention/attention-store.js', () => ({
  startAttentionTracking: () => () => undefined,
}));
vi.mock('../../../shared/attention/modal-layers.js', () => ({
  startModalLayerTracking: () => () => undefined,
}));
vi.mock('../../../shared/chat/chat-drafts-session.js', () => ({
  startChatDraftsSession: () => undefined,
}));
vi.mock('../../../shared/chat/unread-title.js', () => ({
  useUnreadTitle: () => undefined,
}));
vi.mock('../../../shared/desktop/popup-diagnostics-badge.js', () => ({
  PopupDebugBadge: () => null,
}));
vi.mock('../../../shared/desktop/use-desktop-bridge.js', () => ({
  useDesktopBridge: () => undefined,
}));
vi.mock('../../../shared/lib/web-push.js', () => ({
  syncExistingWebPush: () => Promise.resolve(),
}));
vi.mock('../../../shared/preferences/ui-prefs-sync.js', () => ({
  startPreferencesSync: () => () => undefined,
}));
vi.mock('../../../shared/socket/use-chat-socket.js', () => ({
  useChatSocket: () => undefined,
}));
vi.mock('../../../shared/socket/ws-debug-badge.js', () => ({
  WsDebugBadge: () => null,
}));
vi.mock('../../../shared/views/views-session.js', () => ({
  startViewsSession: () => undefined,
}));
vi.mock('../app-shell-aux.js', () => ({
  AppBadgeSync: () => null,
  AssistantPanelHost: () => null,
  NotificationsCenterHost: () => null,
  WhatsNewPanelHost: () => null,
}));
vi.mock('../app-toaster.js', () => ({ AppToaster: () => null }));
vi.mock('../circuit-frame.js', () => ({ CircuitFrame: () => null }));
vi.mock('../downloads-popover.js', () => ({ DownloadsPanelHost: () => null }));
vi.mock('../edge-scrollbar.js', () => ({ EdgeScrollbar: () => null }));
vi.mock('../layout-jitter-logger.js', () => ({
  startLayoutJitterLogger: () => () => undefined,
}));
vi.mock('../live-graph.js', () => ({ LiveGraph: () => null }));
vi.mock('../module-warmup.js', () => ({
  startModuleWarmup: () => Promise.resolve(),
}));
vi.mock('../node-rail.js', () => ({ NodeRail: () => <nav data-testid="node-rail" /> }));
vi.mock('../right-rail.js', () => ({ RightRail: () => <aside data-testid="right-rail" /> }));
vi.mock('../shell-panel.js', () => ({ ShellPanel: () => <header data-testid="shell-panel" /> }));
vi.mock('../use-link-interception.js', () => ({ useLinkInterception: () => undefined }));
vi.mock('../use-search-shortcut.js', () => ({ useSearchShortcut: () => undefined }));
vi.mock('../card-stack-host.js', () => ({ CardStackHost: () => null }));
vi.mock('../top-bar.js', () => ({ TopBar: () => <div data-testid="top-bar" /> }));
vi.mock('../use-card-stack.js', () => ({ useCardStack: () => [] }));
vi.mock('../../../features/projects/components/project-create-host.js', () => ({
  ProjectCreateHost: () => null,
}));
vi.mock('../../../shared/chat/dialog-hosts.js', () => ({ ChatDialogHosts: () => null }));
vi.mock('../../../shared/custom-fields/number-confirm.js', () => ({
  NumberConfirmHost: () => null,
}));
vi.mock('../../../shared/tasks/task-create-host.js', () => ({ TaskCreateHost: () => null }));
vi.mock('../../type-settings-host.js', () => ({ TypeSettingsHost: () => null }));
vi.mock('./global-voice-mini-player.js', () => ({ GlobalVoiceMiniPlayer: () => null }));
vi.mock('./tab-viewer-keep-alive-host.js', () => ({ TabViewerKeepAliveHost: () => null }));

import { DesktopWorkspaceShell } from './desktop-workspace-shell.js';
import { TabShellFrame } from './tab-shell-pane.js';

beforeEach(() => {
  vi.clearAllMocks();
  (window as unknown as Record<string, unknown>).nodusDesktop = {
    shellVersion: '1.0.22',
    platform: 'windows',
  };
  clearAllTabRouters();
  clearAllTabDirtyAndDispose();
  usePortalTabsStore.setState({
    tabs: [],
    activeId: null,
    mountedIds: [],
    histories: {},
    lastActiveAt: {},
    reloadNonce: {},
  });
});

afterEach(() => {
  cleanup();
  delete (window as unknown as Record<string, unknown>).nodusDesktop;
  clearAllTabRouters();
  clearAllTabDirtyAndDispose();
  usePortalTabsStore.setState({
    tabs: [],
    activeId: null,
    mountedIds: [],
    histories: {},
    lastActiveAt: {},
    reloadNonce: {},
  });
});

describe('DesktopWorkspaceShell, TabShellFrame и экраны вкладки (#1992)', () => {
  it('монтирует каркас, регистрирует все мосты, проверяет beforeunload и подтверждение dirty-вкладки', () => {
    usePortalTabsStore.setState({
      tabs: [
        { id: 't1', url: '/tasks', pinned: false },
        { id: 't2', url: '/letters', pinned: false },
      ],
      activeId: 't1',
      mountedIds: ['t1', 't2'],
      histories: {
        t1: { entries: ['/tasks'], index: 0 },
        t2: { entries: ['/letters'], index: 0 },
      },
      lastActiveAt: { t1: Date.now(), t2: Date.now() },
      reloadNonce: {},
    });

    const { unmount } = render(<DesktopWorkspaceShell />);
    expect(document.documentElement.dataset.appShell).toBe('1');
    expect(getActiveTabIdForStores()).toBe('t1');
    expect(isTabMounted('t1')).toBe(true);
    expect(isTabMounted('t-missing')).toBe(false);

    // Мосты вкладок и карточек работают без ошибок.
    act(() => {
      setPortalTabTitle('t1', 'Чат·Проект');
    });
    expect(usePortalTabsStore.getState().tabs.find((t) => t.id === 't1')?.title).toBe('Чат·Проект');
    act(() => {
      openInNewTab('/projects', { focus: false });
      openCardViaBridge({ kind: 'task', id: '00000000-0000-4000-8000-000000000001' });
      openKbPageViaBridge('page-1', 'sec-1');
      openKbSpaceViaBridge('space-1');
      expect(replaceTopMessengerCard({ conversationId: 'c1', threadRootId: null })).toBe(false);
      openExtBridge('/calendar');
      openConvBridge({
        conversationId: 'c1',
        url: '/chat/c1',
        threadRootId: null,
        messageId: null,
      });
    });

    // beforeunload молчит на чистых вкладках и срабатывает при dirty-вкладке.
    const cleanEv = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanEv);
    expect(cleanEv.defaultPrevented).toBe(false);

    setTabDirty('t1', 'kb-editor', true);
    const dirtyEv = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyEv);
    expect(dirtyEv.defaultPrevented).toBe(true);

    // Запрос перезагрузки dirty-вкладки открывает UnsavedDraftDialog -> «Остаться».
    act(() => {
      requestReloadActivePortalTab();
    });
    const stayBtn = screen.getByRole('button', { name: /Остаться/i });
    fireEvent.click(stayBtn);

    // Запрос закрытия dirty-вкладки -> подтверждаем закрытие.
    act(() => {
      requestClosePortalTab('t1');
    });
    const discardBtn = screen.getByRole('button', { name: /Закрыть без сохранения/i });
    fireEvent.click(discardBtn);
    expect(usePortalTabsStore.getState().tabs.some((t) => t.id === 't1')).toBe(false);

    unmount();
    expect(document.documentElement.dataset.appShell).toBeUndefined();
  });

  it('TabShellFrame выставляет #content только активной вкладке', () => {
    const { rerender } = render(
      <TabContextProvider tabId="t1" isActive={true}>
        <TabShellFrame />
      </TabContextProvider>,
    );
    expect(document.getElementById('content')?.getAttribute('data-active-tab')).toBe('true');

    rerender(
      <TabContextProvider tabId="t1" isActive={false}>
        <TabShellFrame />
      </TabContextProvider>,
    );
    expect(document.getElementById('content')).toBeNull();
  });

  it('TabErrorScreen и TabNotFoundScreen перезагружают вкладку и возвращают на /home', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    usePortalTabsStore.setState({
      tabs: [{ id: 't1', url: '/broken', pinned: false }],
      activeId: 't1',
      mountedIds: ['t1'],
      histories: { t1: { entries: ['/broken'], index: 0 } },
      lastActiveAt: { t1: Date.now() },
      reloadNonce: {},
    });

    const { rerender } = render(
      <TabContextProvider tabId="t1" isActive={true}>
        <TabErrorScreen error={new Error('boom')} />
      </TabContextProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Обновить вкладку/i }));
    expect(usePortalTabsStore.getState().reloadNonce['t1']).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: /На главную/i }));
    expect(usePortalTabsStore.getState().tabs[0]?.url).toBe('/home');

    rerender(
      <TabContextProvider tabId="t1" isActive={true}>
        <TabNotFoundScreen />
      </TabContextProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /На главную/i }));
    expect(mockRouterNavigate).toHaveBeenCalledWith({ to: '/home', replace: true });
    errSpy.mockRestore();
  });
});
