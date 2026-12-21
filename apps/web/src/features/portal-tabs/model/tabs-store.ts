import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { getCurrentUserId } from '../../../shared/lib/current-user-id.js';
import { zodPersistMerge } from '../../../shared/lib/persist-zod.js';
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
  clearPendingNavigation,
  pendingBefore,
  rememberPendingNavigation,
  snapshotTabs,
  takePendingAfter,
  takePendingBefore,
} from './tabs-pending.js';
import { computeSanitizedTabs } from './tabs-sanitize.js';

export {
  clearLegacyPortalTabsStorage,
  PORTAL_TABS_STORE_NAME,
  portalTabsEnvelopeSchema,
  portalTabsStorageKey,
  readScopedPortalTabs,
};

/**
 * Вкладки браузерного типа (#1038 фаза C, ADR-0055): полоса живёт в панели
 * оболочки, поэтому стор активен ТОЛЬКО в оболочке (контроллер монтируется
 * из AppShell при isDesktopShell(); в браузере стором никто не пользуется).
 *
 * Модель: вкладка — адрес (pathname+search, БЕЗ hash) + закреп + сессионный
 * заголовок; у каждой вкладки СВОЯ история навигаций (модель браузера:
 * запись навигации обрезает хвост вперёд), активная вкладка одна. История и
 * заголовки сессионные — персистится только состав вкладок и активная
 * (частичная загрузка: после рестарта история вкладки = её текущий адрес).
 *
 * navSeq — счётчик НАМЕРЕНИЙ навигации (переключение/открытие/назад-вперёд):
 * его растит контроллер и ведёт роутер на текущую запись активной вкладки.
 * recordNavigation навигационного намерения НЕ даёт — он отражает уже
 * случившийся переход (внешнюю навигацию). activate — низкоуровневая
 * активация без намерения: вызвавший сам ведёт роутер (мост deep-link).
 */

/** Сколько переходов хранит история одной вкладки (модель браузера — глубина). */
const HISTORY_LIMIT = 50;

export interface PortalTab {
  id: string;
  /** pathname+search без hash — как хранит контроллер (onResolved). */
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
  navSeq: number;
  seedFromLocation(url: string): void;
  activate(id: string): void;
  switchTab(id: string): void;
  recordNavigation(url: string): void;
  /** Возвращает id новой вкладки. */
  openTab(url: string, options?: { focus?: boolean }): string;
  closeTab(id: string): void;
  togglePin(id: string): void;
  /** Конечная позиция после переупорядочивания; клампится в незакреплённый диапазон. */
  moveTab(id: string, index: number): void;
  setTabTitle(title: string | undefined): void;
  /** Вычищает вкладки и истории с несуществующими маршрутами (#1290). */
  sanitizeTabs(isValidUrl: (url: string) => boolean, fallbackUrl: string): void;
  /** Сбрасывает адрес и историю активной вкладки (выход из 404/ошибки, #1290). */
  replaceActiveUrl(url: string): void;
  back(): void;
  forward(): void;
  /** Показан блокер ухода: временно вернуть полосу к состоянию до намерения (#1544). */
  rollbackPendingNavigation(): void;
  /** Уход подтверждён: применить отложенное состояние намерения (#1544). */
  applyPendingNavigation(): void;
  /** Уход отменён: вернуть состояние до намерения и забыть его (#1544). */
  discardPendingNavigation(): void;
  /** Навигация дошла до адреса: намерение исполнено, снимок больше не нужен. */
  settlePendingNavigation(): void;
}

function makeTabId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function activeTabOf(state: Pick<TabsState, 'tabs' | 'activeId'>): PortalTab | undefined {
  return state.tabs.find((t) => t.id === state.activeId);
}

/** История вкладки; у восстановленной после рестарта — её текущий адрес. */
function historyOf(
  state: Pick<TabsState, 'tabs' | 'histories'>,
  id: string | null | undefined,
): TabHistory | undefined {
  if (!id) return undefined;
  const existing = state.histories[id];
  if (existing) return existing;
  const tab = state.tabs.find((t) => t.id === id);
  return tab ? { entries: [tab.url], index: 0 } : undefined;
}

/** Крайние позиции перетаскивания/вставки: незакреплённые живут после закреплённых. */
function unpinnedRange(tabs: readonly PortalTab[]): { from: number; to: number } {
  return { from: tabs.filter((t) => t.pinned).length, to: tabs.length };
}

/** url зеркалит текущую запись истории (инвариант стора — опора контроллера). */
function withCurrentUrl(tabs: PortalTab[], id: string, url: string): PortalTab[] {
  return tabs.map((t) => (t.id === id ? { ...t, url } : t));
}

export const usePortalTabsStore = create<TabsState>()(
  persist(
    (set, get) => ({
      tabs: [],
      activeId: null,
      histories: {},
      navSeq: 0,

      rollbackPendingNavigation() {
        const before = pendingBefore();
        if (before) set(before);
      },

      applyPendingNavigation() {
        const after = takePendingAfter();
        if (after) set(after);
      },

      discardPendingNavigation() {
        const before = takePendingBefore();
        if (before) set(before);
      },

      settlePendingNavigation() {
        clearPendingNavigation();
      },

      seedFromLocation(url) {
        const state = get();
        if (state.tabs.length > 0) return;
        clearPendingNavigation();
        const id = makeTabId();
        set({
          tabs: [{ id, url, pinned: false }],
          activeId: id,
          histories: { [id]: { entries: [url], index: 0 } },
          // navSeq не растёт: сеанс стартует на текущем адресе, роутер уже там.
        });
      },

      activate(id) {
        const state = get();
        if (!state.tabs.some((t) => t.id === id) || state.activeId === id) return;
        const before = snapshotTabs(state);
        set({ activeId: id });
        rememberPendingNavigation(before, get());
      },

      switchTab(id) {
        const state = get();
        const target = state.tabs.find((t) => t.id === id);
        if (!target || state.activeId === id) return;
        const before = snapshotTabs(state);
        set({ activeId: id, navSeq: state.navSeq + 1 });
        rememberPendingNavigation(before, get());
      },

      recordNavigation(url) {
        clearPendingNavigation();
        const state = get();
        const tab = activeTabOf(state);
        if (!tab) return;
        const history = historyOf(state, tab.id) ?? { entries: [tab.url], index: 0 };
        if (url === history.entries[history.index]) return;
        // Модель браузера: новая запись обрезает хвост «вперёд».
        const entries = [...history.entries.slice(0, history.index + 1), url].slice(-HISTORY_LIMIT);
        set({
          tabs: withCurrentUrl(state.tabs, tab.id, url),
          histories: {
            ...state.histories,
            [tab.id]: { entries, index: entries.length - 1 },
          },
        });
      },

      openTab(url, options) {
        const state = get();
        const id = makeTabId();
        const focus = options?.focus ?? true;
        // Новая вкладка — СПРАВА, в конец полосы (закреплённые — всегда
        // ведущая группа, новая идёт после них); фокус решает активацию.
        const tabs = [...state.tabs, { id, url, pinned: false }];
        const before = focus ? snapshotTabs(state) : null;
        set({
          tabs,
          histories: { ...state.histories, [id]: { entries: [url], index: 0 } },
          ...(focus ? { activeId: id, navSeq: state.navSeq + 1 } : {}),
        });
        if (before) rememberPendingNavigation(before, get());
        return id;
      },

      closeTab(id) {
        const state = get();
        const index = state.tabs.findIndex((t) => t.id === id);
        if (index < 0) return;
        const tabs = state.tabs.filter((t) => t.id !== id);
        const histories = { ...state.histories };
        delete histories[id];
        if (state.activeId !== id) {
          set({ tabs, histories });
          return;
        }
        const before = snapshotTabs(state);
        // Активную закрываем: сосед слева, нет — сосед справа; вкладок нет —
        // новая вкладка с дефолтным адресом.
        const neighbor = tabs[index - 1] ?? tabs[index];
        if (neighbor) {
          set({ tabs, histories, activeId: neighbor.id, navSeq: state.navSeq + 1 });
          rememberPendingNavigation(before, get());
          return;
        }
        const nextId = makeTabId();
        set({
          tabs: [{ id: nextId, url: '/home', pinned: false }],
          histories: { [nextId]: { entries: ['/home'], index: 0 } },
          activeId: nextId,
          navSeq: state.navSeq + 1,
        });
        rememberPendingNavigation(before, get());
      },

      togglePin(id) {
        const state = get();
        const tab = state.tabs.find((t) => t.id === id);
        if (!tab) return;
        const toggled = { ...tab, pinned: !tab.pinned };
        // Закреп: в конец закреплённой группы; откреп: первым среди
        // незакреплённых — закреплённые всегда ведущая группа полосы.
        const rest = state.tabs.filter((t) => t.id !== id);
        const target = toggled.pinned ? unpinnedRange(state.tabs).from : unpinnedRange(rest).from;
        rest.splice(Math.min(target, rest.length), 0, toggled);
        set({ tabs: rest });
      },

      moveTab(id, index) {
        const state = get();
        const tab = state.tabs.find((t) => t.id === id);
        // Закреплённые не перетаскиваются (всегда ведущая группа).
        if (!tab || tab.pinned) return;
        const rest = state.tabs.filter((t) => t.id !== id);
        const { from, to } = unpinnedRange(rest);
        const target = Math.min(Math.max(index, from), to);
        if (state.tabs.findIndex((t) => t.id === id) === target) return;
        rest.splice(target, 0, tab);
        set({ tabs: rest });
      },

      setTabTitle(title) {
        const state = get();
        const tab = activeTabOf(state);
        if (!tab || (tab.title ?? undefined) === title) return;
        set({ tabs: state.tabs.map((t) => (t.id === tab.id ? { ...t, title } : t)) });
      },

      sanitizeTabs(isValidUrl, fallbackUrl) {
        const sanitized = computeSanitizedTabs(get(), isValidUrl, fallbackUrl, makeTabId);
        if (sanitized) {
          clearPendingNavigation();
          set(sanitized);
        }
      },

      replaceActiveUrl(url) {
        const state = get();
        const tab = activeTabOf(state);
        if (!tab) return;
        // Снимаем сессионный title (например «Чат·Имя» при выходе из 404/ошибки).
        clearPendingNavigation();
        set({
          tabs: state.tabs.map((t) => (t.id === tab.id ? { ...t, url, title: undefined } : t)),
          histories: { ...state.histories, [tab.id]: { entries: [url], index: 0 } },
        });
      },

      back() {
        const state = get();
        const tab = activeTabOf(state);
        const history = historyOf(state, tab?.id);
        if (!tab || !history || history.index <= 0) return;
        const url = history.entries[history.index - 1];
        if (url === undefined) return;
        const before = snapshotTabs(state);
        set({
          tabs: withCurrentUrl(state.tabs, tab.id, url),
          histories: { ...state.histories, [tab.id]: { ...history, index: history.index - 1 } },
          navSeq: state.navSeq + 1,
        });
        rememberPendingNavigation(before, get());
      },

      forward() {
        const state = get();
        const tab = activeTabOf(state);
        const history = historyOf(state, tab?.id);
        if (!tab || !history || history.index >= history.entries.length - 1) return;
        const url = history.entries[history.index + 1];
        if (url === undefined) return;
        const before = snapshotTabs(state);
        set({
          tabs: withCurrentUrl(state.tabs, tab.id, url),
          histories: { ...state.histories, [tab.id]: { ...history, index: history.index + 1 } },
          navSeq: state.navSeq + 1,
        });
        rememberPendingNavigation(before, get());
      },
    }),
    {
      name: PORTAL_TABS_STORE_NAME,
      version: 1,
      storage: createScopedPortalTabsStorage<Pick<TabsState, 'tabs' | 'activeId'>>(),
      // Персистится только состав вкладок (без сессионных заголовков) и
      // активная; истории сессионные — после рестарта история вкладки =
      // её текущий адрес (фабрика historyOf).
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
 * сбрасывая сессионную историю и не затирая чужой/прежний кэш в хранилище.
 */
export function rehydrateForUser(userId: string | null = getCurrentUserId()): void {
  const { tabs, activeId } = readScopedPortalTabs(userId);
  withSuppressedPortalTabsPersist(() => {
    usePortalTabsStore.setState({ tabs, activeId, histories: {}, navSeq: 0 });
  });
}

// Сброс сессии: очищаем память вкладок (без перезаписи per-user localStorage) и legacy-ключ.
registerSessionReset(() => rehydrateForUser(null));

/** Селекторы ◀▶ (подписка на выведенный boolean — лишних перерисовок нет). */
export function canBack(
  state: Pick<TabsState, 'tabs' | 'activeId' | 'histories'>,
  id: string | null,
): boolean {
  const history = historyOf(state, id);
  return !!history && history.index > 0;
}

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
