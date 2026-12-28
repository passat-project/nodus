import {
  CARD_TAB_LIMITS,
  extractSourceTabId,
  isPersonalTabId,
  isPinnedTabId,
  personalTabId,
  type CardKind,
  type CardTabsPref,
  type PinnedCardTab,
} from '@nodus/contracts';

import {
  createCardTabsState,
  mergeGroups,
  normalizeGroups,
  splitTab,
  type CardTabsState,
} from './card-tabs-model.js';
import {
  groupsFromDefaultGroups,
  groupsFromPref,
  isFileTabId,
  prefFromState,
} from './card-tabs-prefs.js';

/** Сохранённые ширины колонки реквизитов и областей вкладок карточки. */
export interface CardTabsWidths {
  data?: number;
  groups?: number[];
}

/** Настройки инициализации движка вкладок карточки (`useCardTabs`). */
export interface UseCardTabsOptions {
  kind: CardKind;
  /** Стабильные вкладки вида в системном порядке (до скрытия). */
  stableTabs: readonly string[];
  /** Открытые файловые вкладки (runtime `file:<id>`), сессионные. */
  fileTabs?: readonly string[];
  /** Дефолтная активная, если личного порядка ещё нет. */
  defaultActive?: string;
  /** Системная раскладка областей до первого личного изменения. */
  defaultGroups?: readonly (readonly string[])[];
  /** Активная вкладка, которой управляет хост (файл открыт/закрыт). */
  requestedActive?: string;
  /** Ключ сущности в той же карточке (например, id письма при переходе по
   *  связи, #1887): смена сбрасывает раскладку/ширину/панель/активную к
   *  свежему состоянию из prefs или `defaultActive`, как при перемонтировании. */
  resetKey?: string;
}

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

/** Активировать вкладку в области, где она находится. */
export function activateIn(state: CardTabsState, tabId: string): CardTabsState {
  const group = state.groups.find((entry) => entry.tabs.includes(tabId));
  if (!group) return state;
  return {
    ...state,
    groups: state.groups.map((entry) =>
      entry.id === group.id ? { ...entry, active: tabId } : entry,
    ),
    visited: { ...state.visited, [tabId]: true },
    focusGroupId: group.id,
  };
}

/** Пересобрать runtime-состояние областей из prefs или системной раскладки. */
export function rebuildCardTabsState(
  pref: CardTabsPref | undefined,
  options: UseCardTabsOptions,
  hidden: string[],
  previous?: CardTabsState,
): CardTabsState {
  const groups = pref
    ? groupsFromPref(pref, {
        stableTabs: options.stableTabs,
        fileTabs: options.fileTabs ?? [],
        hidden,
        defaultGroups: options.defaultGroups,
      })
    : groupsFromDefaultGroups(options.defaultGroups, {
        stableTabs: options.stableTabs,
        fileTabs: options.fileTabs ?? [],
        hidden,
      });
  // Активная: сохранённая в prefs или первая видимая — `defaultActive` только без prefs.
  const activeHint = previous
    ? undefined
    : pref
      ? options.requestedActive && isFileTabId(options.requestedActive)
        ? options.requestedActive
        : undefined
      : options.defaultActive;
  return createCardTabsState(groups, {
    activeTab: activeHint,
    visited: previous ? Object.keys(previous.visited) : [],
    focusGroupId:
      previous?.focusGroupId ??
      (!pref && activeHint
        ? (groups.find((group) => group.tabs.includes(activeHint))?.id ?? null)
        : null),
  });
}

/**
 * Вкладка в «+» области (#1076): у каждой области свой «+», и галочка —
 * «эта вкладка в ЭТОЙ области». Снять — скрыть вкладку (последнюю в области
 * или закреплённую типом нельзя); поставить — показать здесь. `null` — нельзя.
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

/** Добавить личную вкладку-источник через «+» в указанную (или первую) область (#637). */
export function applyAddCustomTab(
  state: CardTabsState,
  customTabs: readonly PinnedCardTab[],
  hidden: readonly string[],
  tab: PinnedCardTab,
  groupId?: string,
): { customTabs: PinnedCardTab[]; hidden: string[]; state: CardTabsState } {
  const nextCustomTabs = [...customTabs.filter((entry) => entry.id !== tab.id), tab].slice(
    0,
    CARD_TAB_LIMITS.personal,
  );
  const runtimeId = personalTabId(tab.id);
  const targetId =
    groupId && state.groups.some((group) => group.id === groupId)
      ? groupId
      : (state.groups[0]?.id ?? 'area-1');
  const nextGroups =
    state.groups.length > 0
      ? state.groups.map((group) =>
          group.id === targetId
            ? {
                ...group,
                tabs: group.tabs.includes(runtimeId) ? group.tabs : [...group.tabs, runtimeId],
                active: runtimeId,
              }
            : { ...group, tabs: group.tabs.filter((id) => id !== runtimeId) },
        )
      : [{ id: 'area-1', tabs: [runtimeId], active: runtimeId }];
  const nextHidden = hidden.filter((id) => id !== runtimeId);
  const nextState = createCardTabsState(nextGroups, {
    visited: [...Object.keys(state.visited), runtimeId],
    focusGroupId: targetId,
  });
  return { customTabs: nextCustomTabs, hidden: nextHidden, state: nextState };
}

/**
 * Закрыть и удалить личную вкладку-источник `personal:*` из личных настроек (#637).
 * Для не-личных id возвращает `null`; при схлопывании сплита до одной области
 * очищает устаревшие пиксельные ширины `widths.groups`.
 */
export function applyRemoveCustomTab(
  state: CardTabsState,
  customTabs: readonly PinnedCardTab[],
  hidden: readonly string[],
  widths: CardTabsWidths,
  stableTabs: readonly string[],
  runtimeTabId: string,
): {
  customTabs: PinnedCardTab[];
  hidden: string[];
  widths: CardTabsWidths;
  state: CardTabsState;
} | null {
  if (!isPersonalTabId(runtimeTabId)) return null;
  const rawId = extractSourceTabId(runtimeTabId) ?? runtimeTabId;
  const nextCustomTabs = customTabs.filter((entry) => entry.id !== rawId);
  const nextHidden = hidden.filter((id) => id !== runtimeTabId);
  const remainingStable = stableTabs.filter(
    (id) => id !== runtimeTabId && !nextHidden.includes(id),
  );
  const strippedGroups = state.groups
    .map((group) => {
      const tabs = group.tabs.filter((id) => id !== runtimeTabId);
      return {
        ...group,
        tabs,
        active: group.active === runtimeTabId ? (tabs[0] ?? '') : group.active,
      };
    })
    .filter((group) => group.tabs.length > 0);
  const fallbackGroups =
    strippedGroups.length > 0
      ? strippedGroups
      : remainingStable.length > 0
        ? [{ id: 'area-1', tabs: remainingStable, active: remainingStable[0]! }]
        : state.groups;
  const nextState = createCardTabsState(fallbackGroups, {
    visited: Object.keys(state.visited).filter((id) => id !== runtimeTabId),
    focusGroupId: state.focusGroupId,
  });
  const nextWidths =
    nextState.groups.length === 1 && widths.groups?.length
      ? { ...widths, groups: undefined }
      : widths;
  return { customTabs: nextCustomTabs, hidden: nextHidden, widths: nextWidths, state: nextState };
}

/** Пересобрать группы из текущего состояния при изменении стабильных/файловых/скрытых вкладок. */
export function resyncGroupsFromPrevious(
  previous: CardTabsState,
  options: UseCardTabsOptions,
  prefs: {
    hidden: readonly string[];
    widths: CardTabsWidths;
    panelOpen: boolean;
    customTabs: readonly PinnedCardTab[];
  },
  requestedActive?: string,
): CardTabsState {
  const pref = prefFromState(previous, prefs) ?? undefined;
  const groups = groupsFromPref(pref, {
    stableTabs: options.stableTabs,
    fileTabs: options.fileTabs ?? [],
    hidden: prefs.hidden,
    defaultGroups: options.defaultGroups,
  });
  const active =
    requestedActive &&
    isFileTabId(requestedActive) &&
    groups.some((group) => group.tabs.includes(requestedActive))
      ? requestedActive
      : undefined;
  return createCardTabsState(groups, {
    activeTab: active,
    visited: Object.keys(previous.visited),
    focusGroupId: previous.focusGroupId,
  });
}

/** Убрать из областей вкладки, попавшие в `hidden` после гидратации/миграции. */
export function pruneHiddenGroups(
  previous: CardTabsState,
  hidden: readonly string[],
  visibleTabs: readonly string[],
): CardTabsState {
  const groups = normalizeGroups(
    previous.groups.map((group) => ({
      ...group,
      tabs: group.tabs.filter((id) => !hidden.includes(id)),
    })),
    visibleTabs,
    2,
    visibleTabs[0],
  );
  if (
    groups.length === previous.groups.length &&
    groups.every((group, index) => group.tabs.join() === previous.groups[index]?.tabs.join())
  ) {
    return previous;
  }
  return createCardTabsState(groups, {
    visited: Object.keys(previous.visited),
    focusGroupId: previous.focusGroupId,
  });
}
