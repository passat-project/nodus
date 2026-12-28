import { useSyncExternalStore } from 'react';
import { useStore, type StoreApi } from 'zustand';

import { isDesktopShell } from '../desktop/desktop-bridge.js';
import { registerSessionReset } from '../session-reset.js';
import { BROWSER_TAB_ID, isTabMounted, useTabId } from './tab-context.js';
import { onTabDispose } from './tab-dirty-registry.js';

/**
 * Источник текущего `activeId` десктоп-оболочки для per-tab сторов (#1992, Р3).
 * Регистрируется один раз в `DesktopWorkspaceShell`; в браузере и тестах остаётся `null`
 * (все сторы работают через прежний единый singleton без какой-либо регрессии).
 */
export interface ActiveTabIdSource {
  getActiveTabId: () => string | null;
  subscribe: (listener: () => void) => () => void;
}

let activeTabSource: ActiveTabIdSource | null = null;
const sourceListeners = new Set<() => void>();

function notifySourceListeners(): void {
  for (const fn of [...sourceListeners]) fn();
}

/** Регистрирует источник `activeId` для изоляции экранных сторов по вкладкам. */
export function registerActiveTabIdSource(source: ActiveTabIdSource): () => void {
  activeTabSource = source;
  const unsub = source.subscribe(notifySourceListeners);
  notifySourceListeners();
  return () => {
    unsub();
    if (activeTabSource === source) {
      activeTabSource = null;
      notifySourceListeners();
    }
  };
}

/** Возвращает текущий активный `tabId` десктопа (или `null` вне десктоп-оболочки). */
export function getActiveTabIdForStores(): string | null {
  if (!isDesktopShell() || !activeTabSource) return null;
  return activeTabSource.getActiveTabId();
}

const subscribeActiveTabId = (onStoreChange: () => void): (() => void) => {
  sourceListeners.add(onStoreChange);
  return () => {
    sourceListeners.delete(onStoreChange);
  };
};

const noopTabIdSubscribe = (): (() => void) => () => undefined;
const getNullTabId = (): string | null => null;

/**
 * Проверяет, скрыта ли вкладка в `<Activity mode="hidden">` (смонтирована в пуле
 * `mountedIds`, но не является текущей активной вкладкой). Используется в cleanup
 * эффектов, чтобы отличать простое переключение вкладки от реального unmount внутри
 * активной вкладки (#1992).
 */
export function isTabHiddenInActivity(tabId: string): boolean {
  if (!tabId || tabId === BROWSER_TAB_ID) return false;
  return isTabMounted(tabId) && getActiveTabIdForStores() !== tabId;
}

/** Реактивный хук текущего активного `tabId` (для глобальных компонентов вне `TabShellPane`). */
export function useActiveTabIdForStores(enabled = true): string | null {
  return useSyncExternalStore(
    enabled ? subscribeActiveTabId : noopTabIdSubscribe,
    enabled ? getActiveTabIdForStores : getNullTabId,
    getNullTabId,
  );
}

/** Сигнатура zustand-хука с поддержкой per-tab скоупа (`forTab`, `forEachTab`). */
export interface TabScopedStoreHook<TState> {
  (): TState;
  <TSelected>(selector: (state: TState) => TSelected): TSelected;
  getState: () => TState;
  setState: StoreApi<TState>['setState'];
  subscribe: StoreApi<TState>['subscribe'];
  getInitialState: () => TState;
  /** Возвращает (создавая при необходимости) экземпляр `StoreApi` для конкретной вкладки `tabId`. */
  forTab: (tabId: string) => StoreApi<TState>;
  /** Применяет действие ко всем живым экземплярам стора (включая браузерный singleton). */
  forEachTab: (fn: (store: StoreApi<TState>, tabId: string) => void) => void;
}

/**
 * Создаёт экранный zustand-стор, изолированный по вкладкам десктопа (#1992, Р3):
 * - внутри `<TabContextProvider tabId="...">` (`TabShellPane`, `TabViewerKeepAliveHost`)
 *   читает и пишет строго свой экземпляр `storesByTab.get(tabId)`;
 * - в глобальных хостах десктопа (`SearchCommand`, `NotificationsCenter`, `useDesktopBridge`,
 *   вызовы `.getState()`) обращается к экземпляру текущей активной вкладки;
 * - в обычном браузере (`!isDesktopShell()`) и в unit-тестах работает через прежний
 *   единый `defaultStore` без изменения поведения;
 * - при закрытии/усыплении/перезагрузке вкладки автоматически очищается через `onTabDispose`.
 */
export function createTabScopedStore<TState>(
  factory: () => StoreApi<TState>,
  onReset?: (store: StoreApi<TState>) => void,
): TabScopedStoreHook<TState> {
  const defaultStore = factory();
  const storesByTab = new Map<string, StoreApi<TState>>();

  const getStoreForTab = (tabId: string): StoreApi<TState> => {
    if (!tabId || tabId === BROWSER_TAB_ID) return defaultStore;
    const existing = storesByTab.get(tabId);
    if (existing) return existing;
    const created = factory();
    storesByTab.set(tabId, created);
    onTabDispose(tabId, () => {
      const current = storesByTab.get(tabId);
      if (current === created) {
        onReset?.(current);
        storesByTab.delete(tabId);
      }
    });
    return created;
  };

  const resolveImperativeStore = (): StoreApi<TState> => {
    const activeTabId = getActiveTabIdForStores();
    return activeTabId ? getStoreForTab(activeTabId) : defaultStore;
  };

  // Сброс при logout / смене пользователя: чистим и дефолтный singleton, и все живые вкладки.
  if (onReset) {
    registerSessionReset(() => {
      onReset(defaultStore);
      for (const store of storesByTab.values()) {
        onReset(store);
      }
      storesByTab.clear();
    });
  } else {
    registerSessionReset(() => {
      storesByTab.clear();
    });
  }

  function useTabScopedStore(): TState;
  function useTabScopedStore<TSelected>(selector: (state: TState) => TSelected): TSelected;
  function useTabScopedStore<TSelected>(selector?: (state: TState) => TSelected) {
    const contextTabId = useTabId();
    const needsGlobalActiveTab = contextTabId === BROWSER_TAB_ID;
    const activeTabId = useActiveTabIdForStores(needsGlobalActiveTab);
    const effectiveTabId = needsGlobalActiveTab ? (activeTabId ?? BROWSER_TAB_ID) : contextTabId;
    const targetStore = getStoreForTab(effectiveTabId);
    return useStore(targetStore, selector as (state: TState) => TSelected);
  }

  const hook = useTabScopedStore as TabScopedStoreHook<TState>;
  hook.getState = () => resolveImperativeStore().getState();
  hook.setState = (partial, replace) =>
    resolveImperativeStore().setState(partial as never, replace as never);
  hook.subscribe = (listener) => resolveImperativeStore().subscribe(listener);
  hook.getInitialState = () => resolveImperativeStore().getInitialState();
  hook.forTab = getStoreForTab;
  hook.forEachTab = (fn) => {
    fn(defaultStore, BROWSER_TAB_ID);
    for (const [tabId, store] of storesByTab.entries()) {
      fn(store, tabId);
    }
  };

  return hook;
}
