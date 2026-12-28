import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { ui } from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

import { useAssistantHotkey } from '../../../features/assistant/components/assistant-entry.js';
import { NotificationToasts } from '../../../features/notifications/components/notification-toasts.js';
import { useNotificationSink } from '../../../features/notifications/model/use-notification-sink.js';
import { usePortalTabsStore } from '../../../features/portal-tabs/model/tabs-store.js';
import { useTabsController } from '../../../features/portal-tabs/model/use-tabs-controller.js';
import { usePortalUpdate } from '../../../features/portal-update/model/use-portal-update.js';
import { ProjectCreateHost } from '../../../features/projects/components/project-create-host.js';
import { SearchCommand } from '../../../features/search/components/search-command.js';
import { startSearchSession } from '../../../features/search/model/search-session.js';
import { FileServersSync } from '../../../features/settings/components/file-servers-sync.js';
import { useTimerWidgetBridge } from '../../../features/tasks/model/timer-widget-bridge.js';
import { useWhatsNewAutoOpen } from '../../../features/whats-new/model/use-whats-new-auto-open.js';
import { startNotificationsSession } from '../../../features/notifications/model/notifications-session.js';
import { useAbsenceStatusSync } from '../../../shared/absences/use-absence-status-sync.js';
import { startAttentionTracking } from '../../../shared/attention/attention-store.js';
import { startModalLayerTracking } from '../../../shared/attention/modal-layers.js';
import { startChatDraftsSession } from '../../../shared/chat/chat-drafts-session.js';
import { ChatDialogHosts } from '../../../shared/chat/dialog-hosts.js';
import { MobileChatLayout } from '../../../shared/chat/chat-layout.js';
import { useUnreadTitle } from '../../../shared/chat/unread-title.js';
import { PopupDebugBadge } from '../../../shared/desktop/popup-diagnostics-badge.js';
import { useDesktopBridge } from '../../../shared/desktop/use-desktop-bridge.js';
import { NumberConfirmHost } from '../../../shared/custom-fields/number-confirm.js';
import { AttachmentViewer } from '../../../shared/files/attachment-viewer.js';
import {
  getActiveTabRouter,
  navigateActiveTab,
  openActiveTabCard,
  openActiveTabCards,
  openActiveTabMessengerCard,
  registerActiveTabRouterAdapter,
} from '../../../shared/lib/active-tab-router.js';
import {
  registerCardBridge,
  registerKbPageBridge,
  registerKbSpaceBridge,
  registerReplaceTopMessenger,
} from '../../../shared/lib/card-bridge.js';
import { registerTabBridge } from '../../../shared/lib/tab-bridge.js';
import { registerMountedTabsChecker } from '../../../shared/lib/tab-context.js';
import { hasAnyDirtyTab } from '../../../shared/lib/tab-dirty-registry.js';
import { syncExistingWebPush } from '../../../shared/lib/web-push.js';
import { startPreferencesSync } from '../../../shared/preferences/ui-prefs-sync.js';
import { useChatSocket } from '../../../shared/socket/use-chat-socket.js';
import { WsDebugBadge } from '../../../shared/socket/ws-debug-badge.js';
import { TaskCreateHost } from '../../../shared/tasks/task-create-host.js';
import { UnsavedDraftDialog } from '../../../shared/ui/unsaved-draft-dialog.js';
import { startViewsSession } from '../../../shared/views/views-session.js';
import { getShellValidationRouter } from '../../router-routes.js';
import { TypeSettingsHost } from '../../type-settings-host.js';
import {
  AppBadgeSync,
  AssistantPanelHost,
  NotificationsCenterHost,
  WhatsNewPanelHost,
} from '../app-shell-aux.js';
import { AppToaster } from '../app-toaster.js';
import { parseCardStack } from '../card-stack.js';
import { CircuitFrame } from '../circuit-frame.js';
import { DownloadsPanelHost } from '../downloads-popover.js';
import { EdgeScrollbar } from '../edge-scrollbar.js';
import { startLayoutJitterLogger } from '../layout-jitter-logger.js';
import { LiveGraph } from '../live-graph.js';
import { startModuleWarmup } from '../module-warmup.js';
import { NodeRail } from '../node-rail.js';
import { useRailHidden } from '../rail-visibility.js';
import { EDGE_W_COLLAPSED, RightRail } from '../right-rail.js';
import { ShellPanel } from '../shell-panel.js';
import { useShellStore } from '../shell-store.js';
import { useLinkInterception } from '../use-link-interception.js';
import { useSearchShortcut } from '../use-search-shortcut.js';
import {
  createDesktopActiveTabAdapter,
  openConversationFromPush,
  openExternalPortalUrl,
  registerDirtyConfirmHandler,
  reloadTabById,
  requestCloseTab,
  requestReloadActiveTab,
  type DirtyTabConfirmRequest,
} from './desktop-tabs-runtime.js';
import { TabShellFrame, TabShellPane } from './tab-shell-pane.js';

/** Интервал проверки «засыпания» давно неиспользуемых вкладок (5 минут, Р11). */
const SLEEP_SWEEP_INTERVAL_MS = 5 * 60_000;

/**
 * Единый каркас десктоп-оболочки Nodus (#1992, Р1): монтируется один раз на окно.
 * Содержит стабильную верхнюю панель `ShellPanel`, `NodeRail`, `RightRail`,
 * сетевые/сессионные хуки и пул независимых живых вкладок `TabShellPane` в `<Activity>`.
 */
export function DesktopWorkspaceShell() {
  const theme = useShellStore((s) => s.theme);
  const tabs = usePortalTabsStore((s) => s.tabs);
  const activeId = usePortalTabsStore((s) => s.activeId);
  const mountedIds = usePortalTabsStore((s) => s.mountedIds);
  const reloadNonce = usePortalTabsStore((s) => s.reloadNonce);
  const [confirmReq, setConfirmReq] = useState<DirtyTabConfirmRequest | null>(null);

  // Старт, санация и переключение пользователя для стора вкладок (валидация по реальному дереву маршрутов).
  useTabsController(getShellValidationRouter());

  // Синхронный адаптер активной вкладки для глобальных компонентов оболочки (Р2).
  useLayoutEffect(() => {
    const adapter = createDesktopActiveTabAdapter(TabShellFrame);
    const unsubAdapter = registerActiveTabRouterAdapter(adapter);
    const unsubBridge = registerTabBridge({
      openInNewTab: (url, options) => {
        usePortalTabsStore.getState().openTab(url, { focus: options?.focus ?? true });
      },
      openConversationFromPush,
      openExternalPortalUrl,
      setTabTitle: (tabId, title) => usePortalTabsStore.getState().setTabTitle(tabId, title),
      requestCloseTab,
      requestReloadActiveTab,
    });
    const unsubConfirm = registerDirtyConfirmHandler(setConfirmReq);
    registerMountedTabsChecker((id) => usePortalTabsStore.getState().mountedIds.includes(id));

    return () => {
      registerMountedTabsChecker(null);
      unsubConfirm();
      unsubBridge();
      unsubAdapter();
    };
  }, []);

  // Таймер мягкого усыпления неактивных чистых вкладок старше 30 минут (Р11).
  useEffect(() => {
    const timer = window.setInterval(() => {
      usePortalTabsStore.getState().sleepIdleTabs();
    }, SLEEP_SWEEP_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, []);

  // Единый десктопный `beforeunload`: предупреждает при наличии несохранённых правок на любой вкладке (Р9).
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasAnyDirtyTab()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  // 4 моста shared-слоя, привязанных к активной вкладке (Р1).
  useEffect(() => registerCardBridge((ref, rect) => openActiveTabCard(ref, rect)), []);
  useEffect(
    () =>
      registerKbPageBridge((pageId, headingSlug) => {
        navigateActiveTab({
          to: '/company/kb/pages/$pageId',
          params: { pageId },
          ...(headingSlug ? { hash: headingSlug } : {}),
        });
      }),
    [],
  );
  useEffect(
    () =>
      registerKbSpaceBridge((spaceId) => {
        navigateActiveTab({ to: '/company/kb/spaces/$spaceId', params: { spaceId } });
      }),
    [],
  );
  useEffect(
    () =>
      registerReplaceTopMessenger(({ conversationId, threadRootId }) => {
        const activeRouter = getActiveTabRouter();
        if (!activeRouter) return false;
        const search = activeRouter.state.location.search;
        const stack = parseCardStack(search.cards, search.occ);
        const top = stack[stack.length - 1];
        if (!top || top.kind !== 'messenger') return false;
        openActiveTabMessengerCard(conversationId, threadRootId);
        return true;
      }),
    [],
  );

  // Перехват ссылок в активной вкладке (модификатор/средний клик — новая вкладка).
  useLinkInterception(
    openActiveTabCards,
    useCallback((href: string) => navigateActiveTab({ href }), []),
  );

  const railHidden = useRailHidden();
  const viewerStripW = railHidden ? 0 : EDGE_W_COLLAPSED;

  useAssistantHotkey();
  useChatSocket();
  usePortalUpdate();
  useNotificationSink();
  useAbsenceStatusSync();
  useWhatsNewAutoOpen();
  useUnreadTitle();
  useDesktopBridge({ onOpenCard: openActiveTabCard });
  useTimerWidgetBridge();
  useSearchShortcut();

  useEffect(() => {
    const stopJitter = startLayoutJitterLogger();
    const stopAttention = startAttentionTracking();
    const stopModalLayers = startModalLayerTracking();
    const stopPreferences = startPreferencesSync();
    startChatDraftsSession();
    startViewsSession();
    startSearchSession();
    startNotificationsSession();
    void startModuleWarmup();
    void syncExistingWebPush();
    return () => {
      stopJitter();
      stopAttention();
      stopModalLayers();
      stopPreferences();
    };
  }, []);

  useLayoutEffect(() => {
    document.documentElement.dataset.appShell = '1';
    return () => {
      delete document.documentElement.dataset.appShell;
    };
  }, []);

  const stressMode =
    typeof window !== 'undefined' &&
    Number(new URLSearchParams(window.location.search).get('stress') ?? 0) >= 1000;

  const warmTabs = useMemo(() => {
    const mountedSet = new Set(mountedIds);
    return tabs.filter((t) => mountedSet.has(t.id) || t.id === activeId);
  }, [tabs, mountedIds, activeId]);

  const handleConfirmDiscard = () => {
    if (!confirmReq) return;
    const { mode, tabId } = confirmReq;
    setConfirmReq(null);
    if (mode === 'close') {
      usePortalTabsStore.getState().closeTab(tabId);
    } else {
      reloadTabById(tabId);
    }
  };

  return (
    <MobileChatLayout value={false}>
      <TooltipProvider>
        <FileServersSync />
        <a
          href="#content"
          className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:border focus:border-border focus:bg-card focus:px-3 focus:py-2 focus:text-sm"
        >
          {ui.common.skipToContent}
        </a>
        <div
          data-app-shell-root=""
          className="flex h-screen flex-col overflow-hidden bg-background"
        >
          <ShellPanel />
          <div className="flex min-h-0 min-w-0 flex-1">
            {stressMode ? <LiveGraph /> : null}
            <NodeRail />
            <div className="relative flex min-w-0 flex-1">
              <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                {warmTabs.map((tab) => (
                  <TabShellPane
                    key={`${tab.id}:${reloadNonce[tab.id] ?? 0}`}
                    tab={tab}
                    isActive={tab.id === activeId}
                    reloadNonce={reloadNonce[tab.id] ?? 0}
                  />
                ))}
                {/* Глобальный якорь по контуру мягкой рамы для ассистента и тостов (Р1, z-[90]). */}
                <div className="pointer-events-none absolute inset-0 z-[90] isolate mt-2 mb-2 ml-2 overflow-hidden rounded-2xl">
                  <NotificationToasts />
                  <AssistantPanelHost />
                </div>
                <DownloadsPanelHost />
              </div>
              <RightRail />
            </div>
          </div>
        </div>
        <CircuitFrame />
        <EdgeScrollbar />
        <WsDebugBadge />
        <PopupDebugBadge />
        <SearchCommand />
        <NotificationsCenterHost />
        <WhatsNewPanelHost />
        {/* Временный монтаж 5 диалог-хостов и AttachmentViewer на уровне окна до Пакета 2 (Р1). */}
        <ChatDialogHosts />
        <TaskCreateHost />
        <TypeSettingsHost />
        <ProjectCreateHost />
        <NumberConfirmHost />
        <AttachmentViewer stripW={viewerStripW} />
        <AppBadgeSync />
        <AppToaster theme={theme} isMobile={false} />
        <UnsavedDraftDialog
          open={confirmReq !== null}
          title={
            confirmReq?.mode === 'reload'
              ? ui.desktop.tabReloadDirtyTitle
              : ui.desktop.tabCloseDirtyTitle
          }
          body={
            confirmReq?.mode === 'reload'
              ? ui.desktop.tabReloadDirtyBody
              : ui.desktop.tabCloseDirtyBody
          }
          discardLabel={
            confirmReq?.mode === 'reload'
              ? ui.desktop.tabReloadDirtyDiscard
              : ui.desktop.tabCloseDirtyDiscard
          }
          onStay={() => setConfirmReq(null)}
          onDiscard={handleConfirmDiscard}
        />
      </TooltipProvider>
    </MobileChatLayout>
  );
}
