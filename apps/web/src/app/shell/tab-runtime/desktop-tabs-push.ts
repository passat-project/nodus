import { usePortalTabsStore } from '../../../features/portal-tabs/model/tabs-store.js';
import { historyOf } from '../../../features/portal-tabs/model/tabs-store-utils.js';
import { requestMessageJump, requestMessageJumpForTab } from '../../../shared/chat/jump-store.js';
import {
  navigateActiveTab,
  openActiveTabCards,
  openActiveTabMessengerCard,
} from '../../../shared/lib/active-tab-router.js';
import type { PushConversationPayload, TabBridgePort } from '../../../shared/lib/tab-bridge.js';
import { parseCardStack } from '../card-stack.js';
import {
  getExistingTabRouter,
  requestCloseTab,
  requestReloadActiveTab,
} from './desktop-tabs-runtime.js';

/** Извлекает pathname без query и hash. */
function pathnameOf(url: string): string {
  return url.split('?')[0]?.split('#')[0] ?? url;
}

/**
 * Обработка клика по десктоп-пушу чата / `nodus://chat/<id>` (В2 #1992):
 * новая вкладка НИКОГДА не создаётся сама:
 * 1) если этот `conversationId` уже открыт на вкладке — фокусируем её (даже спящую)
 *    и обновляем `?thread=`/`jumpStore` именно этой вкладки;
 * 2) иначе если активная вкладка уже на `/chat*` — навигируем в ней;
 * 3) иначе — открываем (или подменяем) карточку-слайдер `messenger:<id>` поверх текущей вкладки.
 */
export function openConversationFromPush(payload: PushConversationPayload): void {
  const state = usePortalTabsStore.getState();
  const targetPath = `/chat/${payload.conversationId}`;
  const existingTab = state.tabs.find((t) => pathnameOf(t.url) === targetPath);

  if (existingTab) {
    const existingRouter = getExistingTabRouter(existingTab.id);
    if (!existingRouter) {
      if (existingTab.url !== payload.url) {
        const hist = historyOf(state, existingTab.id) ?? { entries: [existingTab.url], index: 0 };
        const nextEntries = [...hist.entries.slice(0, hist.index + 1), payload.url];
        state.syncHistoryFromRouter(
          existingTab.id,
          nextEntries,
          nextEntries.length - 1,
          payload.url,
        );
      }
      state.switchTab(existingTab.id);
    } else {
      state.switchTab(existingTab.id);
      const { pathname, searchStr } = existingRouter.state.location;
      if (`${pathname}${searchStr}` !== payload.url) {
        void existingRouter.navigate({ href: payload.url } as never);
      }
    }
    if (payload.messageId) {
      requestMessageJumpForTab(
        existingTab.id,
        payload.conversationId,
        payload.messageId,
        payload.threadRootId ?? null,
      );
    }
    return;
  }

  const active = state.tabs.find((t) => t.id === state.activeId);
  if (active && pathnameOf(active.url).startsWith('/chat')) {
    navigateActiveTab({ href: payload.url });
    if (payload.messageId) {
      requestMessageJump(payload.conversationId, payload.messageId, payload.threadRootId ?? null);
    }
    return;
  }

  if (payload.messageId) {
    requestMessageJump(payload.conversationId, payload.messageId, payload.threadRootId ?? null);
  }
  openActiveTabMessengerCard(payload.conversationId, payload.threadRootId ?? null);
}

/** Разрешённый формат внутреннего относительного URL портала (аналог `openUrlEventSchema`). */
const SAFE_PORTAL_URL_RE = /^\/(?!(\/|api\/))[^\s\\]*$/;
const MAX_PORTAL_URL_LENGTH = 2048;

/**
 * Обработка внешней ссылки на портал `nodus://open?url=…` (В3 #1992):
 * проверяет относительный путь на границе порта (defense-in-depth против open redirect/XSS);
 * если это чистый стек карточек `/?cards=…` — открываем поверх текущей вкладки;
 * иначе (включая `/tasks?cards=letter:<id>`) — навигируем текущую активную вкладку.
 */
export function openExternalPortalUrl(url: string): void {
  if (!url || url.length > MAX_PORTAL_URL_LENGTH || !SAFE_PORTAL_URL_RE.test(url)) return;
  const [rawPath = '/', rawQuery = ''] = url.split('?');
  const pathname = rawPath.split('#')[0] || '/';
  if (pathname === '/' && rawQuery) {
    const params = new URLSearchParams(rawQuery.split('#')[0]);
    const refs = parseCardStack(params.get('cards') ?? undefined, params.get('occ') ?? undefined);
    if (refs.length > 0) {
      openActiveTabCards(refs);
      return;
    }
  }
  navigateActiveTab({ href: url });
}

/** Собирает полный порт моста вкладок десктоп-оболочки для `registerTabBridge` (#1992, #2012). */
export function createDesktopTabBridgePort(): TabBridgePort {
  return {
    openInNewTab: (url, opts) =>
      usePortalTabsStore
        .getState()
        .openTab(url, { focus: opts?.focus ?? true, title: opts?.title }),
    openOrFocusFileTab: (url, opts) =>
      usePortalTabsStore
        .getState()
        .openOrFocusTab(url, { focus: opts?.focus ?? true, title: opts?.title }),
    openConversationFromPush,
    openExternalPortalUrl,
    setTabTitle: (tabId, title) => usePortalTabsStore.getState().setTabTitle(tabId, title),
    requestCloseTab,
    requestReloadActiveTab,
  };
}
