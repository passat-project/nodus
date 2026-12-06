import { ui, type SavedView } from '@nodus/contracts';

import type { CardTabsState } from '../../../shared/ui/entity-card/card-tabs-types.js';
import type { ProjectTabId } from '../lib/project-tabs.js';
import { projectViewTabDefs } from './project-tab-strip.js';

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
