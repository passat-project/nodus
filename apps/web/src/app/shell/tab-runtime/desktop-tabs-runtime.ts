import type { AnyRouter, RouteComponent } from '@tanstack/react-router';

import { usePortalTabsStore } from '../../../features/portal-tabs/model/tabs-store.js';
import { historyOf } from '../../../features/portal-tabs/model/tabs-store-utils.js';
import {
  stageMessengerConversation,
  stageMessengerNavigation,
  stageMessengerThread,
} from '../../../shared/chat/messenger-nav.js';
import {
  syncWindowHref,
  type ActiveTabLocation,
  type ActiveTabNavigateOptions,
  type ActiveTabRouterAdapter,
  type ActiveTabRouterHandle,
} from '../../../shared/lib/active-tab-router.js';
import { queryClient } from '../../../shared/lib/query-client.js';
import { isTabDirty, onTabDispose } from '../../../shared/lib/tab-dirty-registry.js';
import { useCardMotionStore } from '../card-motion-store.js';
import { cardStackSearch, parseCardStack, sameCard, type CardRef } from '../card-stack.js';
import { createTabRouter, type TabRouterInstance } from './tab-router-factory.js';

export { openConversationFromPush, openExternalPortalUrl } from './desktop-tabs-push.js';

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

/** Стабильный пустой объект search, чтобы `useSyncExternalStore` не зацикливался на `{}` (#1992). */
const EMPTY_SEARCH: Record<string, unknown> = Object.freeze({});

/**
 * Инвалидирует активные запросы текущей вкладки, не тревожа фоновые офисные сессии
 * (`office-session`) других вкладок в `TabViewerKeepAliveHost` (#1992).
 */
export function invalidateActiveTabQueries(): void {
  void queryClient.invalidateQueries({
    refetchType: 'active',
    predicate: (query) => {
      const key = query.queryKey;
      return !(Array.isArray(key) && key[0] === 'files' && key[1] === 'office-session');
    },
  });
}

/** Выполняет перезагрузку вкладки `tabId`: освобождает ресурсы, растит `reloadNonce` и обновляет кэш. */
export function reloadTabById(tabId: string): void {
  usePortalTabsStore.getState().bumpReloadNonce(tabId);
  invalidateActiveTabQueries();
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

/** Извлекает срез `ActiveTabLocation` из роутера TanStack. */
function locationFromRouter(router: AnyRouter): ActiveTabLocation {
  const loc = router.state.location;
  const search = loc.search as Record<string, unknown> | undefined;
  return {
    pathname: loc.pathname,
    searchStr: loc.searchStr,
    search: search && Object.keys(search).length > 0 ? search : EMPTY_SEARCH,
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
    useCardMotionStore.getState().setCardClosing(false);
    useCardMotionStore.getState().setLastSource(sourceRect ?? null);
    void router.navigate({
      to: router.state.location.pathname,
      search: (prev: Record<string, unknown>) => {
        const stack = parseCardStack(prev.cards, prev.occ);
        const top = stack[stack.length - 1];
        const cardRef = ref as CardRef;
        return top && sameCard(top, cardRef) ? prev : cardStackSearch(prev, [...stack, cardRef]);
      },
    } as never);
  };

  const openCards = (refs: readonly { kind: string; id: string; occ?: string }[]) => {
    const router = getActiveRouter();
    if (!router || refs.length === 0) return;
    useCardMotionStore.getState().setCardClosing(false);
    void router.navigate({
      to: router.state.location.pathname,
      search: (prev: Record<string, unknown>) => {
        const next = [...parseCardStack(prev.cards, prev.occ)];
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
        return top && sameCard(top, cardRef)
          ? prev
          : cardStackSearch(prev, [...stack.slice(0, -1), cardRef]);
      },
    } as never);
  };

  return {
    getRouter: () => getActiveRouter() as unknown as ActiveTabRouterHandle | null,
    getLocation: () => {
      const router = getActiveRouter();
      if (router) return locationFromRouter(router);
      const state = usePortalTabsStore.getState();
      const active = state.tabs.find((t) => t.id === state.activeId);
      const url = active?.url ?? '/home';
      const [pathname = '/home', rawSearch = ''] = url.split('?');
      return {
        pathname,
        searchStr: rawSearch ? `?${rawSearch}` : '',
        search: EMPTY_SEARCH,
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
