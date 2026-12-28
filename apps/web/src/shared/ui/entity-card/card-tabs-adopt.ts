import type { CardTabsPref } from '@nodus/contracts';

import { createCardTabsState, type CardTabsState } from './card-tabs-model.js';
import { groupsFromPref, isFileTabId } from './card-tabs-prefs.js';

/** Поля опций движка, нужные для восстановления раскладки из prefs. */
export interface AdoptStoredPrefOptions {
  stableTabs: readonly string[];
  fileTabs?: readonly string[];
  requestedActive?: string;
  defaultGroups?: readonly (readonly string[])[];
}

/** Восстанавливает runtime-раскладку областей из внешних prefs (гидратация/другой таб). */
export function adoptStoredPref(
  pref: CardTabsPref,
  options: AdoptStoredPrefOptions,
  hidden: string[],
  previous: CardTabsState,
): CardTabsState {
  const groups = groupsFromPref(pref, {
    stableTabs: options.stableTabs,
    fileTabs: options.fileTabs ?? [],
    hidden,
    defaultGroups: options.defaultGroups,
  });
  return createCardTabsState(groups, {
    activeTab:
      options.requestedActive && isFileTabId(options.requestedActive)
        ? options.requestedActive
        : undefined,
    visited: Object.keys(previous.visited),
    focusGroupId: previous.focusGroupId,
  });
}
