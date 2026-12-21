import { ui, type SavedView, type UnreadBuckets } from '@nodus/contracts';

import type { CardTabDef } from '../../../shared/ui/entity-card/card-tab-strip.js';
import type { CardTabsState } from '../../../shared/ui/entity-card/card-tabs-types.js';
import { solveCardWidths } from '../../../shared/ui/entity-card/card-tabs-width.js';
import { PROJECT_DEFAULT_GROUPS, PROJECT_TAB_IDS, type ProjectTabId } from '../lib/project-tabs.js';
import { PROJECT_TAB_DEFS, projectViewTabDefs } from './project-tab-strip.js';

/** Системные вкладки + закреплённые типом + динамические списки + личные (#435, #637). */
export function stableTabsOf(
  availableTabIds: readonly ProjectTabId[],
  viewTabs: readonly SavedView[],
  pinnedIds: readonly string[],
  personalIds: readonly string[],
): string[] {
  const views = projectViewTabDefs(viewTabs).map((tab) => tab.id);
  const at = availableTabIds.indexOf('tasks') + 1;
  return [
    ...availableTabIds.slice(0, at),
    ...pinnedIds,
    ...views,
    ...personalIds,
    ...availableTabIds.slice(at),
  ];
}

/** Где вкладка, если она в СОСЕДНЕЙ области (#1076): «слева»/«справа» в «+». */
export function sideOfTab(state: CardTabsState, groupId: string, tabId: string): string | null {
  const index = state.groups.findIndex((group) => group.tabs.includes(tabId));
  if (index < 0 || state.groups[index]!.id === groupId) return null;
  return index === 0 ? ui.projects.tabsSideLeft : ui.projects.tabsSideRight;
}

/** Собирает определения видимых вкладок карточки проекта с счётчиками непрочитанных. */
export function buildProjectTabDefs(params: {
  availableTabIds: readonly ProjectTabId[];
  visibleTabs: readonly string[];
  viewTabs: readonly SavedView[];
  sourceTabDefs: readonly CardTabDef[];
  channelUnread?: UnreadBuckets;
  chatUnread?: UnreadBuckets;
}): CardTabDef[] {
  const visible = new Set(params.visibleTabs);
  return [
    ...PROJECT_TAB_DEFS.filter(
      (tab) => params.availableTabIds.includes(tab.id as ProjectTabId) && visible.has(tab.id),
    ).map((tab) => {
      if (tab.id === 'channel' && params.channelUnread) {
        return { ...tab, unread: params.channelUnread };
      }
      if (tab.id === 'chat' && params.chatUnread) {
        return { ...tab, unread: params.chatUnread };
      }
      return tab;
    }),
    ...projectViewTabDefs(params.viewTabs).filter((tab) => visible.has(tab.id)),
    ...params.sourceTabDefs.filter((tab) => visible.has(tab.id)),
  ];
}

/** Возвращает доступные ID вкладок и стартовые группы колонок с учётом флага БЗ. */
export function resolveProjectTabConfig(showKbTab: boolean) {
  return {
    availableTabIds: showKbTab ? PROJECT_TAB_IDS : PROJECT_TAB_IDS.filter((id) => id !== 'kb'),
    defaultGroups: showKbTab
      ? PROJECT_DEFAULT_GROUPS
      : PROJECT_DEFAULT_GROUPS.map((group) => group.filter((id) => id !== 'kb')),
  };
}

/** Рассчитывает ширины областей вкладок и боковой панели чата карточки проекта. */
export function solveProjectCardWidths(params: {
  rowWidth: number;
  groups: CardTabsState['groups'];
  prefWidths: readonly number[] | undefined;
  panelRequested: boolean;
}) {
  return solveCardWidths({
    rowWidth: params.rowWidth,
    groups: params.groups.map((group, index) => ({
      id: group.id,
      isChat: group.tabs.includes('channel') || group.tabs.includes('chat'),
      prefW: params.prefWidths?.[index],
    })),
    panelOpen: params.panelRequested,
    panelW: 300,
  });
}

/** Активирует вкладку `tabId` в её области или возвращает `null`, если она отсутствует либо уже активна. */
export function activateTabInState(state: CardTabsState, tabId: string): CardTabsState | null {
  const group = state.groups.find((entry) => entry.tabs.includes(tabId));
  if (!group) return null;
  if (group.active === tabId && state.focusGroupId === group.id && state.visited[tabId]) {
    return null;
  }
  return {
    ...state,
    groups: state.groups.map((entry) =>
      entry.id === group.id ? { ...entry, active: tabId } : entry,
    ),
    visited: { ...state.visited, [tabId]: true },
    focusGroupId: group.id,
  };
}
