import type { AnyRouter, RouteComponent } from '@tanstack/react-router';

import { usePortalTabsStore } from '../../../features/portal-tabs/model/tabs-store.js';
import { historyOf } from '../../../features/portal-tabs/model/tabs-store-utils.js';
import { requestMessageJump } from '../../../shared/chat/jump-store.js';
import {
  stageMessengerConversation,
  stageMessengerNavigation,
  stageMessengerThread,
} from '../../../shared/chat/messenger-nav.js';
import {
  navigateActiveTab,
  openActiveTabCards,
  openActiveTabMessengerCard,
  syncWindowHref,
  type ActiveTabLocation,
  type ActiveTabNavigateOptions,
  type ActiveTabRouterAdapter,
  type ActiveTabRouterHandle,
} from '../../../shared/lib/active-tab-router.js';
import { queryClient } from '../../../shared/lib/query-client.js';
import type { PushConversationPayload } from '../../../shared/lib/tab-bridge.js';
import { isTabDirty, onTabDispose } from '../../../shared/lib/tab-dirty-registry.js';
import { cardStackSearch, parseCardStack, sameCard, type CardRef } from '../card-stack.js';
import { useShellStore } from '../shell-store.js';
import { createTabRouter, type TabRouterInstance } from './tab-router-factory.js';

/** Запрос подтверждения потери правок при закрытии или перезагрузке dirty-вкладки (#1992). */
export interface DirtyTabConfirmRequest {
  mode: 'close' | 'reload';
  tabId: string;
}

const tabRouters = new Map<string, TabRouterInstance>();
const runtimeListeners = new Set<() => void>();
let dirtyConfirmHandler: ((req: DirtyTabConfirmRequest) => void) | null = null;

/** Уведомляет глобальных подписчиков (`useActiveTabLocation`) о смене активной вкладки или её URL. */
export function notifyActiveTabRuntime(): void {
  for (const fn of [...runtimeListeners]) fn();
}

/** Регистрирует UI-обработчик диалога подтверждения `UnsavedDraftDialog` для dirty-вкладок. */
export function registerDirtyConfirmHandler(
  handler: ((req: DirtyTabConfirmRequest) => void) | null,
): () => void {
  dirtyConfirmHandler = handler;
  return () => {
    if (dirtyConfirmHandler === handler) dirtyConfirmHandler = null;
  };
}

/**
 * Синхронно возвращает существующий `TabRouter` для вкладки `tabId` или создаёт
 * новый из её истории в `usePortalTabsStore`, регистрируя очистку в `onTabDispose`.
 */
export function getOrCreateTabRouter(tabId: string, frameComponent: RouteComponent): AnyRouter {
  const existing = tabRouters.get(tabId);
  if (existing) return existing.router;

  const state = usePortalTabsStore.getState();
  const history = historyOf(state, tabId) ?? { entries: ['/home'], index: 0 };
  const instance = createTabRouter(
    tabId,
    history.entries,
    history.index,
    frameComponent,
    notifyActiveTabRuntime,
  );
  tabRouters.set(tabId, instance);
  onTabDispose(tabId, () => {
    const current = tabRouters.get(tabId);
    if (current === instance) {
      current.dispose();
      tabRouters.delete(tabId);
    }
  });
  return instance.router;
}

/** Возвращает уже созданный `TabRouter` (без побочного создания нового экземпляра). */
export function getExistingTabRouter(tabId: string): AnyRouter | null {
  return tabRouters.get(tabId)?.router ?? null;
}

/** Полностью очищает все живые роутеры вкладок (используется в тестах и при сбросе). */
export function clearAllTabRouters(): void {
  for (const [id, entry] of [...tabRouters.entries()]) {
    entry.dispose();
    tabRouters.delete(id);
  }
  notifyActiveTabRuntime();
}

/** Извлекает pathname без query и hash. */
function pathnameOf(url: string): string {
  return url.split('?')[0]?.split('#')[0] ?? url;
}

/** Выполняет перезагрузку вкладки `tabId`: освобождает ресурсы, растит `reloadNonce` и обновляет кэш. */
export function reloadTabById(tabId: string): void {
  usePortalTabsStore.getState().bumpReloadNonce(tabId);
  void queryClient.invalidateQueries();
  notifyActiveTabRuntime();
}

/** Запрашивает закрытие вкладки `tabId` (при `isTabDirty` — фокусирует её и спрашивает пользователя). */
export function requestCloseTab(tabId: string): void {
  if (isTabDirty(tabId) && dirtyConfirmHandler) {
    usePortalTabsStore.getState().switchTab(tabId);
    dirtyConfirmHandler({ mode: 'close', tabId });
    return;
  }
  usePortalTabsStore.getState().closeTab(tabId);
}

/** Запрашивает перезагрузку активной вкладки (при `isTabDirty` — спрашивает пользователя). */
export function requestReloadActiveTab(): void {
  const { activeId } = usePortalTabsStore.getState();
  if (!activeId) {
    window.location.reload();
    return;
  }
  if (isTabDirty(activeId) && dirtyConfirmHandler) {
    dirtyConfirmHandler({ mode: 'reload', tabId: activeId });
    return;
  }
  reloadTabById(activeId);
}

/**
 * Обработка клика по десктоп-пушу чата / `nodus://chat/<id>` (В2 #1992):
 * новая вкладка НИКОГДА не создаётся сама:
 * 1) если этот `conversationId` уже открыт на вкладке — фокусируем её и обновляем `?thread=`/`jumpStore`;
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
      // Вкладка спала: обновляем её историю ДО монтирования роутера, чтобы
      // `createTabRouter` стартовал сразу с целевого URL (вкл. `?thread=`).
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
      const loc = existingRouter.state.location;
      const currentHref = `${loc.pathname}${loc.searchStr}`;
      if (currentHref !== payload.url) {
        void existingRouter.navigate({ href: payload.url } as never);
      }
    }
    if (payload.messageId) {
      requestMessageJump(payload.conversationId, payload.messageId, payload.threadRootId ?? null);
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

/**
 * Обработка внешней ссылки на портал `nodus://open?url=…` (В3 #1992):
 * если это чистый стек карточек `/?cards=…` — открываем поверх текущей вкладки;
 * иначе (включая `/tasks?cards=letter:<id>`) — навигируем текущую активную вкладку.
 */
export function openExternalPortalUrl(url: string): void {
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

/** Извлекает срез `ActiveTabLocation` из роутера TanStack. */
function locationFromRouter(router: AnyRouter): ActiveTabLocation {
  const loc = router.state.location;
  return {
    pathname: loc.pathname,
    searchStr: loc.searchStr,
    search: (loc.search as Record<string, unknown>) ?? {},
    hash: loc.hash ?? '',
  };
}

/** Создаёт адаптер `ActiveTabRouterAdapter` для десктоп-режима (`DesktopWorkspaceShell`). */
export function createDesktopActiveTabAdapter(
  frameComponent: RouteComponent,
): ActiveTabRouterAdapter {
  const getActiveRouter = (): AnyRouter | null => {
    const { activeId } = usePortalTabsStore.getState();
    if (!activeId) return null;
    return getOrCreateTabRouter(activeId, frameComponent);
  };

  const navigateOn = (router: AnyRouter | null, options: ActiveTabNavigateOptions) => {
    if (!router) return;
    void router.navigate(options as never);
  };

  const openCard = (
    ref: { kind: string; id: string; occ?: string },
    sourceRect?: { x: number; y: number; width: number; height: number },
  ) => {
    const router = getActiveRouter();
    if (!router) return;
    useShellStore.getState().setCardClosing(false);
    useShellStore.getState().setLastSource(sourceRect ?? null);
    void router.navigate({
      to: router.state.location.pathname,
      search: (prev: Record<string, unknown>) => {
        const stack = parseCardStack(prev.cards, prev.occ);
        const top = stack[stack.length - 1];
        const cardRef = ref as CardRef;
        if (top && sameCard(top, cardRef)) return prev;
        return cardStackSearch(prev, [...stack, cardRef]);
      },
    } as never);
  };

  const openCards = (refs: readonly { kind: string; id: string; occ?: string }[]) => {
    const router = getActiveRouter();
    if (!router || refs.length === 0) return;
    useShellStore.getState().setCardClosing(false);
    void router.navigate({
      to: router.state.location.pathname,
      search: (prev: Record<string, unknown>) => {
        const stack = parseCardStack(prev.cards, prev.occ);
        const next = [...stack];
        for (const raw of refs) {
          const ref = raw as CardRef;
          const top = next[next.length - 1];
          if (!top || !sameCard(top, ref)) next.push(ref);
        }
        return cardStackSearch(prev, next);
      },
    } as never);
  };

  const replaceTopCard = (ref: { kind: string; id: string; occ?: string }) => {
    const router = getActiveRouter();
    if (!router) return;
    void router.navigate({
      to: router.state.location.pathname,
      replace: true,
      state: (prev: unknown) => prev,
      search: (prev: Record<string, unknown>) => {
        const stack = parseCardStack(prev.cards, prev.occ);
        if (stack.length === 0) return prev;
        const cardRef = ref as CardRef;
        const top = stack[stack.length - 1];
        if (top && sameCard(top, cardRef)) return prev;
        return cardStackSearch(prev, [...stack.slice(0, -1), cardRef]);
      },
    } as never);
  };

  return {
    getRouter: () => getActiveRouter() as unknown as ActiveTabRouterHandle | null,
    getLocation: () => {
      const router = getActiveRouter();
      if (router) return locationFromRouter(router);
      const active = usePortalTabsStore
        .getState()
        .tabs.find((t) => t.id === usePortalTabsStore.getState().activeId);
      const url = active?.url ?? '/home';
      const [pathname = '/home', rawSearch = ''] = url.split('?');
      return {
        pathname,
        searchStr: rawSearch ? `?${rawSearch}` : '',
        search: {},
        hash: '',
      };
    },
    subscribe: (listener) => {
      runtimeListeners.add(listener);
      const unsubStore = usePortalTabsStore.subscribe((state, prev) => {
        if (state.activeId !== prev.activeId) {
          const active = state.tabs.find((t) => t.id === state.activeId);
          if (active) syncWindowHref(active.url);
          listener();
        }
      });
      return () => {
        runtimeListeners.delete(listener);
        unsubStore();
      };
    },
    navigate: (options) => navigateOn(getActiveRouter(), options),
    openCard,
    openCards,
    replaceTopCard,
    openMessengerCard: (conversationId, threadRootId) => {
      const router = getActiveRouter();
      if (!router) return;
      const search = (router.state.location.search as Record<string, unknown>) ?? {};
      const stack = parseCardStack(search.cards, search.occ);
      const top = stack[stack.length - 1];
      if (top?.kind === 'messenger') {
        stageMessengerThread(conversationId, threadRootId ?? null);
        stageMessengerNavigation(conversationId, threadRootId ?? null);
        replaceTopCard({ kind: 'messenger', id: conversationId });
        return;
      }
      stageMessengerConversation(conversationId);
      stageMessengerThread(conversationId, threadRootId ?? null);
      openCard({ kind: 'messenger', id: conversationId });
    },
    back: () => {
      getActiveRouter()?.history.back();
    },
    forward: () => {
      getActiveRouter()?.history.forward();
    },
  };
}
