import { useSyncExternalStore } from 'react';
import type { CardBridgeRef, CardBridgeSourceRect } from './card-bridge.js';

/** Срез адреса активной вкладки (или окна в обычном браузере). */
export interface ActiveTabLocation {
  pathname: string;
  searchStr: string;
  search: Record<string, unknown>;
  hash: string;
}

/** Опции программной навигации в активной вкладке. */
export interface ActiveTabNavigateOptions {
  href?: string;
  to?: string;
  params?: Record<string, string>;
  search?: unknown;
  hash?: string;
  replace?: boolean;
  state?: unknown;
}

/** Минимальный интерфейс роутера вкладки для императивных вызовов вне дерева вкладки. */
export interface ActiveTabRouterHandle {
  navigate: (options: ActiveTabNavigateOptions) => Promise<void> | void;
  history: {
    back: () => void;
    forward: () => void;
  };
  state: {
    location: {
      pathname: string;
      searchStr: string;
      search: Record<string, unknown>;
      hash: string;
    };
  };
}

/**
 * Порт-адаптер активной вкладки (#1992, I6: `shared/lib` не импортирует `app/shell`).
 * В десктоп-оболочке регистрируется `DesktopWorkspaceShell` поверх активного `tabRouter`;
 * в браузере регистрируется `AppShell` поверх корневого `BrowserRouter`.
 */
export interface ActiveTabRouterAdapter {
  getRouter: () => ActiveTabRouterHandle | null;
  getLocation: () => ActiveTabLocation;
  subscribe: (listener: () => void) => () => void;
  navigate: (options: ActiveTabNavigateOptions) => void;
  openCard: (ref: CardBridgeRef, sourceRect?: CardBridgeSourceRect) => void;
  openCards: (refs: readonly CardBridgeRef[]) => void;
  replaceTopCard: (ref: CardBridgeRef) => void;
  openMessengerCard: (conversationId: string, threadRootId?: string | null) => void;
  back: () => void;
  forward: () => void;
}

const DEFAULT_LOCATION: ActiveTabLocation = {
  pathname: '/',
  searchStr: '',
  search: {},
  hash: '',
};

let adapter: ActiveTabRouterAdapter | null = null;
const adapterListeners = new Set<() => void>();
let cachedLocation: ActiveTabLocation = DEFAULT_LOCATION;

function readCurrentLocation(): ActiveTabLocation {
  const next = adapter?.getLocation();
  if (!next) return DEFAULT_LOCATION;
  if (
    cachedLocation.pathname === next.pathname &&
    cachedLocation.searchStr === next.searchStr &&
    cachedLocation.hash === next.hash &&
    cachedLocation.search === next.search
  ) {
    return cachedLocation;
  }
  cachedLocation = next;
  return cachedLocation;
}

function notifyAdapterListeners(): void {
  readCurrentLocation();
  for (const fn of [...adapterListeners]) fn();
}

/** Регистрирует адаптер активного роутера (возвращает cleanup). */
export function registerActiveTabRouterAdapter(next: ActiveTabRouterAdapter): () => void {
  adapter = next;
  const unsubInner = next.subscribe(notifyAdapterListeners);
  notifyAdapterListeners();
  return () => {
    unsubInner();
    if (adapter === next) {
      adapter = null;
      cachedLocation = DEFAULT_LOCATION;
      notifyAdapterListeners();
    }
  };
}

/** Проверяет, зарегистрирован ли адаптер активного роутера. */
export function hasActiveTabRouterAdapter(): boolean {
  return adapter !== null;
}

/** Возвращает текущий активный экземпляр роутера (или `null` до регистрации). */
export function getActiveTabRouter(): ActiveTabRouterHandle | null {
  return adapter?.getRouter() ?? null;
}

/** Возвращает актуальный `pathname + searchStr` активной вкладки (или `window.location`). */
export function getActiveTabHref(): string {
  if (adapter) {
    const loc = adapter.getLocation();
    return loc.pathname + loc.searchStr;
  }
  if (typeof window !== 'undefined') {
    return window.location.pathname + window.location.search;
  }
  return '/';
}

/** Возвращает полный URL активной вкладки с origin (для копирования адреса и `cardLink`). */
export function getActiveTabFullUrl(): string {
  if (typeof window === 'undefined') return getActiveTabHref();
  return `${window.location.origin}${getActiveTabHref()}`;
}

/** Возвращает текущий `pathname` активной вкладки (или `window.location.pathname`). */
export function getActiveTabPathname(): string {
  if (adapter) return adapter.getLocation().pathname;
  return typeof window !== 'undefined' ? window.location.pathname : '/';
}

/** Возвращает текущий `searchStr` активной вкладки (или `window.location.search`). */
export function getActiveTabSearchStr(): string {
  if (adapter) return adapter.getLocation().searchStr;
  return typeof window !== 'undefined' ? window.location.search : '';
}

const subscribeActiveTabLocation = (onStoreChange: () => void): (() => void) => {
  adapterListeners.add(onStoreChange);
  return () => {
    adapterListeners.delete(onStoreChange);
  };
};

const noopLocationSubscribe = (): (() => void) => () => undefined;
const getDefaultLocation = (): ActiveTabLocation => DEFAULT_LOCATION;

/**
 * Реактивный хук адреса активной вкладки для глобальных компонентов
 * `DesktopWorkspaceShell` (`NodeRail`, `RightRail`, `CircuitFrame`, `EdgeScrollbar`,
 * `AssistantPanel`, `NotificationsCenter`). При `enabled=false` не подписывается.
 */
export function useActiveTabLocation(enabled = true): ActiveTabLocation {
  return useSyncExternalStore(
    enabled ? subscribeActiveTabLocation : noopLocationSubscribe,
    enabled ? readCurrentLocation : getDefaultLocation,
    getDefaultLocation,
  );
}

/** Навигация в активной вкладке (через зарегистрированный адаптер). */
export function navigateActiveTab(options: ActiveTabNavigateOptions): void {
  adapter?.navigate(options);
}

/** Открыть карточку поверх стека активной вкладки. */
export function openActiveTabCard(ref: CardBridgeRef, sourceRect?: CardBridgeSourceRect): void {
  adapter?.openCard(ref, sourceRect);
}

/** Открыть стек карточек поверх активной вкладки. */
export function openActiveTabCards(refs: readonly CardBridgeRef[]): void {
  adapter?.openCards(refs);
}

/** Заменить верхнюю карточку стека активной вкладки. */
export function replaceTopActiveTabCard(ref: CardBridgeRef): void {
  adapter?.replaceTopCard(ref);
}

/** Открыть или подменить верхнюю карточку мессенджера в активной вкладке (#1992, В2). */
export function openActiveTabMessengerCard(
  conversationId: string,
  threadRootId?: string | null,
): void {
  adapter?.openMessengerCard(conversationId, threadRootId ?? null);
}

/** Шаг «Назад» в истории активной вкладки (`activeTabRouter.history.back()`). */
export function backActiveTab(): void {
  adapter?.back();
}

/** Шаг «Вперёд» в истории активной вкладки (`activeTabRouter.history.forward()`). */
export function forwardActiveTab(): void {
  adapter?.forward();
}

/**
 * Синхронизирует `window.location` с адресом активной вкладки через `replaceState`
 * (без создания записей в истории WebView), чтобы копирование адреса, перезагрузка
 * окна и RUM-метрики всегда видели актуальный путь активной вкладки.
 */
export function syncWindowHref(href: string): void {
  if (typeof window === 'undefined' || !href.startsWith('/')) return;
  const current = window.location.pathname + window.location.search;
  if (current === href) return;
  try {
    window.history.replaceState(window.history.state, '', href);
  } catch {
    // В тестовой среде или при невалидном origin тихо пропускаем.
  }
}
