import { isPinnedTabId } from '@nodus/contracts';

import { splitTab, mergeGroups, type CardTabsState } from './card-tabs-model.js';

/** Разделить активную вкладку фокусной области (кнопка шапки/меню). */
export function splitActiveTab(state: CardTabsState): CardTabsState {
  const group = state.groups.find((entry) => entry.id === state.focusGroupId) ?? state.groups[0];
  if (!group || state.groups.length >= 2) return state;
  const groups = splitTab(state.groups, group.id, group.active, 'right');
  const target = groups.find((entry) => entry.tabs.includes(group.active));
  return {
    ...state,
    groups,
    focusGroupId: target?.id ?? group.id,
    visited: { ...state.visited, [group.active]: true },
  };
}

/** Соединить области (кнопка шапки/меню); активная — из focus-группы. */
export function mergeAllGroups(state: CardTabsState): CardTabsState {
  if (state.groups.length < 2) return state;
  const groups = mergeGroups(state.groups, state.focusGroupId);
  return { ...state, groups, focusGroupId: groups[0]?.id ?? null };
}

/**
 * Вкладка в «+» области (#1076): у каждой области свой «+», и галочка —
 * «эта вкладка в ЭТОЙ области». Снять — скрыть вкладку (последнюю в области
 * нельзя: область не остаётся пустой); поставить — показать здесь: скрытая
 * появляется в этой области, вкладка из соседней переезжает (вкладка живёт в
 * одной области; последнюю вкладку соседней не забираем). `null` — нельзя.
 */
export function toggleTabInGroup(
  state: Pick<CardTabsState, 'groups'>,
  hidden: readonly string[],
  groupId: string,
  tabId: string,
): { groups: CardTabsState['groups']; hidden: string[] } | null {
  const target = state.groups.find((group) => group.id === groupId);
  if (!target) return null;
  const without = (tabs: readonly string[], active: string) => {
    const rest = tabs.filter((id) => id !== tabId);
    return { tabs: rest, active: active === tabId ? (rest[0] ?? active) : active };
  };
  if (target.tabs.includes(tabId)) {
    if (target.tabs.length <= 1 || isPinnedTabId(tabId)) return null;
    return {
      groups: state.groups.map((group) =>
        group.id === groupId ? { ...group, ...without(group.tabs, group.active) } : group,
      ),
      hidden: [...hidden, tabId],
    };
  }
  const source = state.groups.find((group) => group.tabs.includes(tabId));
  if (source && source.tabs.length <= 1) return null;
  return {
    groups: state.groups.map((group) => {
      if (group.id === groupId) return { ...group, tabs: [...group.tabs, tabId], active: tabId };
      if (group.id === source?.id) return { ...group, ...without(group.tabs, group.active) };
      return group;
    }),
    hidden: hidden.filter((id) => id !== tabId),
  };
}
