import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { getCurrentUserId } from '../../../shared/lib/current-user-id.js';
import { zodPersistMerge } from '../../../shared/lib/persist-zod.js';
import {
  clearAllTabDirtyAndDispose,
  disposeTabResources,
  isTabDirty,
} from '../../../shared/lib/tab-dirty-registry.js';
import { registerSessionReset } from '../../../shared/session-reset.js';
import {
  clearLegacyPortalTabsStorage,
  createScopedPortalTabsStorage,
  PORTAL_TABS_STORE_NAME,
  portalTabsEnvelopeSchema,
  portalTabsStorageKey,
  readScopedPortalTabs,
  withSuppressedPortalTabsPersist,
} from './tabs-persist.js';
import {
  activeTabOf,
  computeCloseTabPatch,
  computeSanitizePatch,
  HISTORY_LIMIT,
  historyOf,
  makeTabId,
  MAX_WARM_TABS,
  mountAndEvictWarmTabs,
  TAB_SLEEP_IDLE_MS,
  unpinnedRange,
  withCurrentUrl,
} from './tabs-store-utils.js';

export {
  clearLegacyPortalTabsStorage,
  MAX_WARM_TABS,
  PORTAL_TABS_STORE_NAME,
  portalTabsEnvelopeSchema,
  portalTabsStorageKey,
  readScopedPortalTabs,
  TAB_SLEEP_IDLE_MS,
};

/**
 * Стор независимых живых вкладок десктоп-оболочки (#1038 фаза C, #1992, ADR-0055):
 * каждая тёплая вкладка из `mountedIds` рендерится в собственном React 19 `<Activity>`
 * со своим `MemoryRouter` (`createTabRouter`). Персистится только состав вкладок и
 * `activeId`; истории, `mountedIds`, `lastActiveAt` и `reloadNonce` — сессионные.
 */

export interface PortalTab {
  id: string;
  /** pathname+search без hash. */
  url: string;
  pinned: boolean;
  /** Сессионный кастомный заголовок (не персистится): «Чат·Имя» фичи чата. */
  title?: string;
}

export interface TabHistory {
  entries: string[];
  index: number;
}

export interface TabsState {
  tabs: PortalTab[];
  activeId: string | null;
  histories: Record<string, TabHistory>;
  /** Идентификаторы «тёплых» (смонтированных в `<Activity>`) вкладок. */
  mountedIds: string[];
  /** Штамп последнего посещения каждой вкладки (ms) для LRU-усыпления. */
  lastActiveAt: Record<string, number>;
  /** Счётчик принудительной перезагрузки вкладки (`key={`${tab.id}:${nonce}`}`). */
  reloadNonce: Record<string, number>;

  seedFromLocation(url: string): void;
  ensureMounted(id: string): void;
  switchTab(id: string): void;
  syncHistoryFromRouter(
    tabId: string,
    entries: readonly string[],
    index: number,
    url: string,
  ): void;
  openTab(url: string, options?: { focus?: boolean }): string;
  closeTab(id: string): void;
  sleepTab(id: string): boolean;
  sleepIdleTabs(now?: number, idleMs?: number): string[];
  bumpReloadNonce(id: string): void;
  togglePin(id: string): void;
  moveTab(id: string, index: number): void;
  setTabTitle(tabId: string, title: string | undefined): void;
  sanitizeTabs(isValidUrl: (url: string) => boolean, fallbackUrl: string): void;
  replaceActiveUrl(url: string): void;
}

export const usePortalTabsStore = create<TabsState>()(
  persist(
    (set, get) => ({
      tabs: [],
      activeId: null,
      histories: {},
      mountedIds: [],
      lastActiveAt: {},
      reloadNonce: {},

      seedFromLocation(url) {
        const state = get();
        if (state.tabs.length > 0) return;
        const id = makeTabId();
        const now = Date.now();
        set({
          tabs: [{ id, url, pinned: false }],
          activeId: id,
          histories: { [id]: { entries: [url], index: 0 } },
          mountedIds: [id],
          lastActiveAt: { [id]: now },
          reloadNonce: {},
        });
      },

      ensureMounted(id) {
        const state = get();
        if (!state.tabs.some((t) => t.id === id)) return;
        const now = Date.now();
        const nextLastActiveAt = { ...state.lastActiveAt, [id]: now };
        const { mountedIds } = mountAndEvictWarmTabs(
          state.mountedIds,
          id,
          state.activeId,
          nextLastActiveAt,
        );
        set({ mountedIds, lastActiveAt: nextLastActiveAt });
      },

      switchTab(id) {
        const state = get();
        if (!state.tabs.some((t) => t.id === id)) return;
        const now = Date.now();
        if (state.activeId === id && state.mountedIds.includes(id)) return;
        const nextLastActiveAt: Record<string, number> = {
          ...state.lastActiveAt,
          ...(state.activeId ? { [state.activeId]: now } : {}),
          [id]: now,
        };
        const { mountedIds } = mountAndEvictWarmTabs(state.mountedIds, id, id, nextLastActiveAt);
        set({ activeId: id, mountedIds, lastActiveAt: nextLastActiveAt });
      },

      syncHistoryFromRouter(tabId, rawEntries, rawIndex, url) {
        const state = get();
        const tab = state.tabs.find((t) => t.id === tabId);
        if (!tab) return;
        const trimmed = rawEntries.length > 0 ? rawEntries.slice(-HISTORY_LIMIT) : [url];
        const dropped = Math.max(0, rawEntries.length - trimmed.length);
        const index = Math.min(Math.max(0, rawIndex - dropped), trimmed.length - 1);
        const current = state.histories[tabId];
        const sameHistory =
          current !== undefined &&
          current.index === index &&
          current.entries.length === trimmed.length &&
          current.entries.every((entry, i) => entry === trimmed[i]);
        if (sameHistory && tab.url === url) return;
        set({
          tabs: tab.url === url ? state.tabs : withCurrentUrl(state.tabs, tabId, url),
          histories: { ...state.histories, [tabId]: { entries: [...trimmed], index } },
        });
      },

      openTab(url, options) {
        const state = get();
        const id = makeTabId();
        const focus = options?.focus ?? true;
        const tabs = [...state.tabs, { id, url, pinned: false }];
        const histories = { ...state.histories, [id]: { entries: [url], index: 0 } };
        if (!focus) {
          set({ tabs, histories });
          return id;
        }
        const now = Date.now();
        const nextLastActiveAt: Record<string, number> = {
          ...state.lastActiveAt,
          ...(state.activeId ? { [state.activeId]: now } : {}),
          [id]: now,
        };
        const { mountedIds } = mountAndEvictWarmTabs(state.mountedIds, id, id, nextLastActiveAt);
        set({ tabs, histories, activeId: id, mountedIds, lastActiveAt: nextLastActiveAt });
        return id;
      },

      closeTab(id) {
        const patch = computeCloseTabPatch(get(), id);
        if (patch) set(patch);
      },

      sleepTab(id) {
        const state = get();
        if (state.activeId === id || !state.mountedIds.includes(id) || isTabDirty(id)) {
          return false;
        }
        disposeTabResources(id);
        set({ mountedIds: state.mountedIds.filter((mid) => mid !== id) });
        return true;
      },

      sleepIdleTabs(now = Date.now(), idleMs = TAB_SLEEP_IDLE_MS) {
        const state = get();
        const toSleep = state.mountedIds.filter(
          (id) =>
            id !== state.activeId &&
            !isTabDirty(id) &&
            now - (state.lastActiveAt[id] ?? 0) >= idleMs,
        );
        if (toSleep.length === 0) return [];
        const sleepSet = new Set(toSleep);
        for (const id of toSleep) disposeTabResources(id);
        set({ mountedIds: state.mountedIds.filter((id) => !sleepSet.has(id)) });
        return toSleep;
      },

      bumpReloadNonce(id) {
        const state = get();
        if (!state.tabs.some((t) => t.id === id)) return;
        disposeTabResources(id);
        const nextNonce = (state.reloadNonce[id] ?? 0) + 1;
        const mountedIds = state.mountedIds.includes(id)
          ? state.mountedIds
          : [...state.mountedIds, id];
        set({ mountedIds, reloadNonce: { ...state.reloadNonce, [id]: nextNonce } });
      },

      togglePin(id) {
        const state = get();
        const tab = state.tabs.find((t) => t.id === id);
        if (!tab) return;
        const toggled = { ...tab, pinned: !tab.pinned };
        const rest = state.tabs.filter((t) => t.id !== id);
        const target = toggled.pinned ? unpinnedRange(state.tabs).from : unpinnedRange(rest).from;
        rest.splice(Math.min(target, rest.length), 0, toggled);
        set({ tabs: rest });
      },

      moveTab(id, index) {
        const state = get();
        const tab = state.tabs.find((t) => t.id === id);
        if (!tab || tab.pinned) return;
        const rest = state.tabs.filter((t) => t.id !== id);
        const { from, to } = unpinnedRange(rest);
        const target = Math.min(Math.max(index, from), to);
        if (state.tabs.findIndex((t) => t.id === id) === target) return;
        rest.splice(target, 0, tab);
        set({ tabs: rest });
      },

      setTabTitle(tabId, title) {
        const state = get();
        const tab = state.tabs.find((t) => t.id === tabId);
        if (!tab || (tab.title ?? undefined) === title) return;
        set({ tabs: state.tabs.map((t) => (t.id === tabId ? { ...t, title } : t)) });
      },

      sanitizeTabs(isValidUrl, fallbackUrl) {
        const patch = computeSanitizePatch(get(), isValidUrl, fallbackUrl);
        if (patch) set(patch);
      },

      replaceActiveUrl(url) {
        const state = get();
        const tab = activeTabOf(state);
        if (!tab) return;
        set({
          tabs: state.tabs.map((t) => (t.id === tab.id ? { ...t, url, title: undefined } : t)),
          histories: { ...state.histories, [tab.id]: { entries: [url], index: 0 } },
        });
      },
    }),
    {
      name: PORTAL_TABS_STORE_NAME,
      version: 1,
      storage: createScopedPortalTabsStorage<Pick<TabsState, 'tabs' | 'activeId'>>(),
      partialize: (state) => ({
        tabs: state.tabs.map(({ id, url, pinned }) => ({ id, url, pinned })),
        activeId: state.activeId,
      }),
      merge: zodPersistMerge<TabsState>(portalTabsEnvelopeSchema),
    },
  ),
);

/**
 * Перечитывает вкладки указанного пользователя из его scoped-ключа localStorage,
 * освобождая все ресурсы вкладок прежней сессии и монтируя на старте только активную вкладку.
 */
export function rehydrateForUser(userId: string | null = getCurrentUserId()): void {
  clearAllTabDirtyAndDispose();
  const { tabs, activeId } = readScopedPortalTabs(userId);
  const validActiveId =
    activeId && tabs.some((t) => t.id === activeId) ? activeId : (tabs[0]?.id ?? null);
  const now = Date.now();
  withSuppressedPortalTabsPersist(() => {
    usePortalTabsStore.setState({
      tabs,
      activeId: validActiveId,
      histories: {},
      mountedIds: validActiveId ? [validActiveId] : [],
      lastActiveAt: validActiveId ? { [validActiveId]: now } : {},
      reloadNonce: {},
    });
  });
}

registerSessionReset(() => rehydrateForUser(null));

/** Селектор «Назад» для полосы оболочки (подписка на выведенный boolean). */
export function canBack(
  state: Pick<TabsState, 'tabs' | 'activeId' | 'histories'>,
  id: string | null,
): boolean {
  const history = historyOf(state, id);
  return !!history && history.index > 0;
}

/** Селектор «Вперёд» для полосы оболочки (подписка на выведенный boolean). */
export function canForward(
  state: Pick<TabsState, 'tabs' | 'activeId' | 'histories'>,
  id: string | null,
): boolean {
  const history = historyOf(state, id);
  return !!history && history.index < history.entries.length - 1;
}

/** Активная вкладка (для чтения вне React — контроллер, мост). */
export function activeTab(state: TabsState): PortalTab | undefined {
  return activeTabOf(state);
}
