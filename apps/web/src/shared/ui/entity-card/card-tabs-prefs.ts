import {
  cardTabsPrefSchema,
  isPersonalTabId,
  isPinnedTabId,
  type CardKind,
  type CardTabGroupPref,
  type CardTabsPref,
  type PinnedCardTab,
} from '@nodus/contracts';

import { normalizeGroups, type CardTabGroup, type CardTabsState } from './card-tabs-model.js';

/** Стабильный плейсхолдер файловых вкладок в prefs (`files`, не `file:<id>`). */
export const FILE_TAB_PLACEHOLDER = 'files';

export function isFileTabId(tabId: string): boolean {
  return tabId.startsWith('file:');
}

/** id вкладки в формате prefs: файл → общий плейсхолдер. */
export function toPrefTab(tabId: string): string {
  return isFileTabId(tabId) ? FILE_TAB_PLACEHOLDER : tabId;
}

/** Восстановление раскладки: `files` разворачивается в реальные вкладки. */
export interface GroupsFromPrefOptions {
  /** Стабильные вкладки карточки в системном порядке (видимые — без скрытых). */
  stableTabs: readonly string[];
  /** Открытые сейчас файловые вкладки (runtime id `file:<id>`). */
  fileTabs?: readonly string[];
  /** Скрытые стабильные вкладки (files не скрывается). */
  hidden?: readonly string[];
  /** Не больше двух областей (v1). */
  maxGroups?: number;
  /** Системная раскладка областей по умолчанию (проект — 2 области): нужна, чтобы
   *  новые асинхронные вкладки вставали в рабочую область, а не в левую «О проекте» (#637). */
  defaultGroups?: readonly (readonly string[])[];
}

/**
 * Дописать новые вкладки в существующие области с учётом системной раскладки и
 * порядка #637: закреплённые типом (`pinned:*`) всегда встают ДО личных (`personal:*`).
 */
function insertAddedTabs(
  resolved: { tabs: string[]; active?: string }[],
  added: readonly string[],
  defaultGroups?: readonly (readonly string[])[],
): void {
  for (const id of added) {
    let targetIdx = 0;
    if (defaultGroups && defaultGroups.length > 0) {
      const foundIdx = defaultGroups.findIndex((group) => group.includes(id));
      targetIdx = foundIdx >= 0 ? foundIdx : defaultGroups.length - 1;
    }
    const target = resolved[Math.min(targetIdx, resolved.length - 1)]!;
    if (isPinnedTabId(id)) {
      const firstPersonal = target.tabs.findIndex(isPersonalTabId);
      if (firstPersonal >= 0) {
        target.tabs.splice(firstPersonal, 0, id);
        continue;
      }
    }
    target.tabs.push(id);
  }
}

/**
 * Собрать runtime-группы из личных prefs: `files` → реальные файловые
 * вкладки, неизвестные id отброшены, скрытые не показываются, новые
 * системные вкладки дописаны в родную/рабочую область (закреплённые типом —
 * до личных), активная вкладка — сохранённая или первая видимая. Пустой/битый
 * prefs — одна область в системном порядке.
 */
export function groupsFromPref(
  pref: CardTabsPref | undefined,
  { stableTabs, fileTabs = [], hidden = [], maxGroups = 2, defaultGroups }: GroupsFromPrefOptions,
): CardTabGroup[] {
  const files = fileTabs.slice();
  const hiddenSet = new Set(hidden.filter((id) => id !== FILE_TAB_PLACEHOLDER && !isFileTabId(id)));
  const visibleStable = stableTabs.filter((id) => !hiddenSet.has(id));
  const known = new Set([...visibleStable, ...files, FILE_TAB_PLACEHOLDER]);
  const fileGroupIndex = pref
    ? pref.groups.findIndex((group) => group.tabs.includes(FILE_TAB_PLACEHOLDER))
    : -1;

  const resolved: { tabs: string[]; active?: string }[] = [];
  for (const [index, group] of (pref?.groups ?? []).entries()) {
    const tabs: string[] = [];
    for (const tab of group.tabs) {
      if (tab === FILE_TAB_PLACEHOLDER) {
        // Файлы живут в ОДНОЙ области (первой, где был плейсхолдер).
        if (index === fileGroupIndex) tabs.push(...files);
        continue;
      }
      if (!known.has(tab) || hiddenSet.has(tab)) continue;
      tabs.push(tab);
    }
    const deduped = [...new Set(tabs)];
    if (deduped.length === 0) continue;
    const active =
      group.active === FILE_TAB_PLACEHOLDER
        ? (deduped.find((id) => isFileTabId(id)) ?? deduped[0])
        : group.active && deduped.includes(group.active)
          ? group.active
          : undefined;
    resolved.push({ tabs: deduped, active });
  }

  // Новые системные/закреплённые вкладки, которых не было в сохранённом порядке, —
  // раскладываются по `defaultGroups` (или в первую область), закреплённые — до личных (#637).
  if (resolved.length > 0) {
    const placed = new Set(resolved.flatMap((group) => group.tabs));
    const added = visibleStable.filter((id) => !placed.has(id));
    if (added.length > 0) insertAddedTabs(resolved, added, defaultGroups);
  }

  // Файлы открыты, но области файлов в prefs не было — в первую область.
  if (files.length > 0 && !resolved.some((group) => group.tabs.some(isFileTabId))) {
    if (resolved.length > 0) resolved[0]!.tabs.push(...files);
    else resolved.push({ tabs: [...visibleStable, ...files] });
  }

  if (resolved.length === 0) {
    const fallback = [...visibleStable, ...files];
    if (fallback.length === 0) return [];
    return [{ id: 'area-1', tabs: fallback, active: fallback[0]! }];
  }

  const groups: CardTabGroup[] = resolved.slice(0, maxGroups).map((group, index) => ({
    id: `area-${index + 1}`,
    tabs: group.tabs,
    active: group.active && group.tabs.includes(group.active) ? group.active : group.tabs[0]!,
  }));

  // Переполнение prefs (2+) уже обрезано, но normalizeGroups ещё раз
  // гарантирует дедуп/непустоту/активные.
  return normalizeGroups(groups, [...visibleStable, ...files], maxGroups, visibleStable[0]);
}

/**
 * Системная раскладка по умолчанию (нет личных prefs): проект открывается
 * двумя областями — «О проекте» слева, остальные вкладки справа (вердикт
 * владельца 11.11.2026). Не указанные в раскладке новые системные вкладки и
 * файлы дописываются в последнюю область (закреплённые типом — до личных) и не теряются.
 */
export function groupsFromDefaultGroups(
  defaults: readonly (readonly string[])[] | undefined,
  { stableTabs, fileTabs = [], hidden = [], maxGroups = 2 }: GroupsFromPrefOptions,
): CardTabGroup[] {
  if (!defaults?.length)
    return groupsFromPref(undefined, { stableTabs, fileTabs, hidden, maxGroups });
  const hiddenSet = new Set(hidden.filter((id) => id !== FILE_TAB_PLACEHOLDER && !isFileTabId(id)));
  const visibleStable = stableTabs.filter((id) => !hiddenSet.has(id));
  const known = new Set([...visibleStable, ...fileTabs, FILE_TAB_PLACEHOLDER]);
  const placed = new Set<string>();
  const groups: CardTabGroup[] = [];
  for (const ids of defaults) {
    const tabs: string[] = [];
    for (const id of ids) {
      if (id === FILE_TAB_PLACEHOLDER) {
        for (const file of fileTabs) {
          if (placed.has(file)) continue;
          placed.add(file);
          tabs.push(file);
        }
        continue;
      }
      if (!known.has(id) || hiddenSet.has(id) || placed.has(id)) continue;
      placed.add(id);
      tabs.push(id);
    }
    if (tabs.length > 0) {
      groups.push({ id: `area-${groups.length + 1}`, tabs, active: tabs[0]! });
    }
  }
  const rest = [
    ...visibleStable.filter((id) => !placed.has(id)),
    ...fileTabs.filter((id) => !placed.has(id)),
  ];
  if (rest.length > 0) {
    if (groups.length > 0) insertAddedTabs(groups, rest, defaults);
    else groups.push({ id: 'area-1', tabs: rest, active: rest[0]! });
  }
  return normalizeGroups(groups, [...visibleStable, ...fileTabs], maxGroups, visibleStable[0]);
}

/** Скрытые вкладки из prefs (files, файловые `file:*` и закреплённые типом скрывать нельзя). */
export function hiddenFromPref(
  pref: CardTabsPref | undefined,
  stableTabs: readonly string[],
): string[] {
  const known = new Set(stableTabs);
  return (pref?.hidden ?? []).filter(
    (id) =>
      id !== FILE_TAB_PLACEHOLDER &&
      !isFileTabId(id) &&
      !isPinnedTabId(id) &&
      known.has(toPrefTab(id)),
  );
}

/** Включить/выключить вкладку в личном наборе. Файловую, последнюю видимую или
 *  закреплённую типом вкладку скрыть нельзя — возвращаем прежний список. */
export function toggleHiddenTab(
  hidden: readonly string[],
  tabId: string,
  stableTabs: readonly string[],
): string[] {
  if (tabId === FILE_TAB_PLACEHOLDER || isFileTabId(tabId) || isPinnedTabId(tabId)) {
    return [...hidden];
  }
  if (hidden.includes(tabId)) return hidden.filter((id) => id !== tabId);
  const visible = stableTabs.filter((id) => !hidden.includes(id));
  if (visible.length <= 1) return [...hidden];
  return [...hidden, tabId];
}

/**
 * Сериализация runtime-состояния в контракт prefs (#745, #637). Файловые вкладки
 * схлопываются в один `files`; если файлы оказались в двух областях,
 * плейсхолдер остаётся в ПЕРВОЙ, из второй файлы убираются (пустая область
 * отбрасывается) — контракт запрещает `files` дважды.
 */
export function prefFromState(
  state: Pick<CardTabsState, 'groups'>,
  options: {
    hidden?: readonly string[];
    widths?: { data?: number; groups?: number[] };
    panelOpen?: boolean;
    customTabs?: readonly PinnedCardTab[];
  } = {},
): CardTabsPref | null {
  const firstFilesGroup = state.groups.findIndex((group) => group.tabs.some(isFileTabId));
  const groups: CardTabGroupPref[] = [];

  for (const [index, group] of state.groups.entries()) {
    const tabs: string[] = [];
    let active: string | undefined;
    for (const tab of group.tabs) {
      if (isFileTabId(tab)) {
        if (index !== firstFilesGroup) continue;
        if (!tabs.includes(FILE_TAB_PLACEHOLDER)) tabs.push(FILE_TAB_PLACEHOLDER);
        if (group.active === tab) active = FILE_TAB_PLACEHOLDER;
        continue;
      }
      if (!tabs.includes(tab)) tabs.push(tab);
      if (group.active === tab) active = tab;
    }
    if (tabs.length === 0) continue;
    groups.push({ tabs, active: active && tabs.includes(active) ? active : tabs[0]! });
  }

  // Схема требует хотя бы одну непустую группу; пустую карточку не пишем
  // (вызывающий код сохраняет прежние настройки) — никаких хардкод-id (I15).
  if (groups.length === 0) return null;

  const kept = groups.slice(0, 2);
  // Нормализация ширин до целых [0..10000]: защищает parse от дробных px при зуме (#1917).
  const clampIntWidth = (value: number | undefined): number | undefined =>
    value !== undefined && Number.isFinite(value)
      ? Math.max(0, Math.min(10_000, Math.round(value)))
      : undefined;
  // Ширины не могут описывать больше областей, чем осталось: после закрытия
  // файла/скрытия вкладки группа исчезает, а `widths.groups` из прошлого
  // состояния остаётся — схема отвергла бы это и карточка падала бы.
  const widths =
    options.widths && kept.length > 1
      ? {
          data: clampIntWidth(options.widths.data),
          groups: options.widths.groups
            ?.slice(0, kept.length)
            .map((value) => clampIntWidth(value) ?? 0),
        }
      : options.widths
        ? { data: clampIntWidth(options.widths.data) }
        : undefined;

  return cardTabsPrefSchema.parse({
    version: 1,
    groups: kept,
    hidden: [...(options.hidden ?? [])],
    widths,
    panelOpen: options.panelOpen,
    ...(options.customTabs && options.customTabs.length > 0
      ? { customTabs: [...options.customTabs] }
      : {}),
  });
}

/** Безопасное чтение prefs из неизвестного JSON (localStorage): битое —
 *  undefined, портал не падает. */
export function parseCardTabsPref(raw: unknown): CardTabsPref | undefined {
  const parsed = cardTabsPrefSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** Системная первая видимая вкладка (дефолт без личного порядка). */
export function firstVisibleTab(
  stableTabs: readonly string[],
  hidden: readonly string[] = [],
): string | undefined {
  return stableTabs.find((id) => !hidden.includes(id));
}

/** Виды карточек для prefs (порядок — как в контракте). */
export const CARD_KINDS: readonly CardKind[] = ['project', 'task', 'letter'];
