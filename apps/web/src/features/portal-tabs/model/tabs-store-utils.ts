import type { PortalTab, TabHistory, TabsState } from './tabs-store.js';

/** Генератор id вкладки (crypto.randomUUID с fallback для старых окружений). */
export function makeTabId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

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

/** url зеркалит текущую запись истории (инвариант стора — опора контроллера). */
export function withCurrentUrl(tabs: PortalTab[], id: string, url: string): PortalTab[] {
  return tabs.map((t) => (t.id === id ? { ...t, url } : t));
}
