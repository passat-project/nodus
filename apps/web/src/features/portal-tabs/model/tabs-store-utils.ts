import { disposeTabResources, isTabDirty } from '../../../shared/lib/tab-dirty-registry.js';
import { computeSanitizedTabs } from './tabs-sanitize.js';
import type { PortalTab, TabHistory, TabsState } from './tabs-store.js';

/** Максимальное число одновременно «тёплых» (смонтированных в `<Activity>`) вкладок (#1992). */
export const MAX_WARM_TABS = 12;

/** Порог простоя (30 мин), после которого неактивная чистая вкладка «засыпает» (#1992). */
export const TAB_SLEEP_IDLE_MS = 30 * 60_000;

/** Сколько переходов хранит история одной вкладки (модель браузера — глубина). */
export const HISTORY_LIMIT = 50;

/** Генератор id вкладки (crypto.randomUUID с fallback для старых окружений). */
export function makeTabId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Возвращает активную вкладку или `undefined`. */
export function activeTabOf(state: Pick<TabsState, 'tabs' | 'activeId'>): PortalTab | undefined {
  return state.tabs.find((t) => t.id === state.activeId);
}

/** История вкладки; у восстановленной после рестарта — её текущий адрес. */
export function historyOf(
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
export function unpinnedRange(tabs: readonly PortalTab[]): { from: number; to: number } {
  return { from: tabs.filter((t) => t.pinned).length, to: tabs.length };
}

/** Возвращает pathname части URL (без query/hash). */
function pathnameOf(url: string): string {
  return url.split(/[?#]/, 1)[0] ?? url;
}

/** Находит первую вкладку, у которой совпадает pathname с `url` (#2012). */
export function findTabByPathname(tabs: readonly PortalTab[], url: string): PortalTab | undefined {
  const targetPath = pathnameOf(url);
  return tabs.find((t) => pathnameOf(t.url) === targetPath);
}

/** Вычисляет патч стора для открытия новой вкладки с опциональным заголовком и фокусом (#2012). */
export function computeOpenTabPatch(
  state: TabsState,
  url: string,
  options?: { focus?: boolean; title?: string },
): { id: string; patch: Partial<TabsState> } {
  const id = makeTabId();
  const focus = options?.focus ?? true;
  const nextTab: PortalTab = {
    id,
    url,
    pinned: false,
    ...(options?.title ? { title: options.title } : {}),
  };
  const tabs = [...state.tabs, nextTab];
  const histories = { ...state.histories, [id]: { entries: [url], index: 0 } };
  if (!focus) return { id, patch: { tabs, histories } };
  const now = Date.now();
  const lastActiveAt: Record<string, number> = {
    ...state.lastActiveAt,
    ...(state.activeId ? { [state.activeId]: now } : {}),
    [id]: now,
  };
  const { mountedIds } = mountAndEvictWarmTabs(state.mountedIds, id, id, lastActiveAt);
  return { id, patch: { tabs, histories, activeId: id, mountedIds, lastActiveAt } };
}

/**
 * Обновляет текущий URL вкладки в массиве вкладок.
 * При смене `pathname` (уход с маршрута чата на другой раздел или другую беседу)
 * сбрасывает сессионный `title`, чтобы заголовок не «прилипал» к новому разделу,
 * но сохранялся при простом скрытии вкладки в `<Activity mode="hidden">` (#1992).
 */
export function withCurrentUrl(tabs: PortalTab[], id: string, url: string): PortalTab[] {
  return tabs.map((t) => {
    if (t.id !== id) return t;
    const samePath = pathnameOf(t.url) === pathnameOf(url);
    return samePath ? { ...t, url } : { ...t, url, title: undefined };
  });
}

/**
 * Добавляет `ensureId` в список тёплых вкладок `mountedIds` и при превышении
 * `MAX_WARM_TABS` синхронно вытесняет самые старые неактивные и не-dirty вкладки,
 * освобождая их ресурсы через `disposeTabResources`.
 */
export function mountAndEvictWarmTabs(
  mountedIds: readonly string[],
  ensureId: string,
  activeId: string | null,
  lastActiveAt: Readonly<Record<string, number>>,
  maxWarm: number = MAX_WARM_TABS,
): { mountedIds: string[]; evictedIds: string[] } {
  const next = mountedIds.includes(ensureId) ? [...mountedIds] : [...mountedIds, ensureId];
  if (next.length <= maxWarm) return { mountedIds: next, evictedIds: [] };

  const candidates = next
    .filter((id) => id !== activeId && id !== ensureId && !isTabDirty(id))
    .sort((a, b) => (lastActiveAt[a] ?? 0) - (lastActiveAt[b] ?? 0));

  const overflow = next.length - maxWarm;
  const evictedIds = candidates.slice(0, overflow);
  if (evictedIds.length === 0) return { mountedIds: next, evictedIds: [] };

  const evictedSet = new Set(evictedIds);
  for (const id of evictedIds) {
    disposeTabResources(id);
  }
  return {
    mountedIds: next.filter((id) => !evictedSet.has(id)),
    evictedIds,
  };
}

/** Вычисляет новое состояние стора при закрытии вкладки `id` с освобождением её ресурсов. */
export function computeCloseTabPatch(state: TabsState, id: string): Partial<TabsState> | null {
  const index = state.tabs.findIndex((t) => t.id === id);
  if (index < 0) return null;

  disposeTabResources(id);

  const tabs = state.tabs.filter((t) => t.id !== id);
  const histories = { ...state.histories };
  delete histories[id];
  const lastActiveAt = { ...state.lastActiveAt };
  delete lastActiveAt[id];
  const reloadNonce = { ...state.reloadNonce };
  delete reloadNonce[id];
  const baseMounted = state.mountedIds.filter((mid) => mid !== id);

  if (state.activeId !== id) {
    return { tabs, histories, mountedIds: baseMounted, lastActiveAt, reloadNonce };
  }

  const now = Date.now();
  const neighbor = tabs[index - 1] ?? tabs[index];
  if (neighbor) {
    const nextLastActiveAt = { ...lastActiveAt, [neighbor.id]: now };
    const { mountedIds } = mountAndEvictWarmTabs(
      baseMounted,
      neighbor.id,
      neighbor.id,
      nextLastActiveAt,
    );
    return {
      tabs,
      histories,
      activeId: neighbor.id,
      mountedIds,
      lastActiveAt: nextLastActiveAt,
      reloadNonce,
    };
  }

  const nextId = makeTabId();
  return {
    tabs: [{ id: nextId, url: '/home', pinned: false }],
    histories: { [nextId]: { entries: ['/home'], index: 0 } },
    activeId: nextId,
    mountedIds: [nextId],
    lastActiveAt: { [nextId]: now },
    reloadNonce: {},
  };
}

/** Вычисляет патч стора после санации невалидных URL и синхронизирует `mountedIds`. */
export function computeSanitizePatch(
  state: TabsState,
  isValidUrl: (url: string) => boolean,
  fallbackUrl: string,
): Partial<TabsState> | null {
  const sanitized = computeSanitizedTabs(state, isValidUrl, fallbackUrl, makeTabId);
  if (!sanitized) {
    if (state.activeId && !state.mountedIds.includes(state.activeId)) {
      const now = Date.now();
      return {
        mountedIds: [...state.mountedIds, state.activeId],
        lastActiveAt: { ...state.lastActiveAt, [state.activeId]: now },
      };
    }
    return null;
  }
  const validIds = new Set(sanitized.tabs.map((t) => t.id));
  for (const oldTab of state.tabs) {
    if (!validIds.has(oldTab.id)) disposeTabResources(oldTab.id);
  }
  const now = Date.now();
  const keptMounted = state.mountedIds.filter((id) => validIds.has(id));
  const nextLastActiveAt: Record<string, number> = {};
  for (const id of validIds) {
    if (state.lastActiveAt[id] !== undefined) nextLastActiveAt[id] = state.lastActiveAt[id];
  }
  nextLastActiveAt[sanitized.activeId] = now;
  const { mountedIds } = mountAndEvictWarmTabs(
    keptMounted,
    sanitized.activeId,
    sanitized.activeId,
    nextLastActiveAt,
  );
  return {
    ...sanitized,
    mountedIds,
    lastActiveAt: nextLastActiveAt,
  };
}
