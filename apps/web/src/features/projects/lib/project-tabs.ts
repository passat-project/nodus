import { ui } from '@nodus/contracts';

import type { CardTabsState } from '../../../shared/ui/entity-card/card-tabs-types.js';

/** Вкладки рабочей зоны карточки проекта (#467, #735): «О проекте» —
 *  обычная вкладка после «Задач» (вердикт владельца 10.11.2026), а не
 *  статичная левая панель. «Структура» — системный дефолт и первая у нового
 *  сотрудника; личный порядок (#746) её перекрывает. «Чат проекта» появится
 *  вместе с пространством проекта (#456).
 *  #435: вкладки-списки — динамические (сохранённые настройки рамки проекта,
 *  `view:<savedViewId>`), идут после «Задач».
 *  #1208: «База знаний» (`kb`) — после «О проекте», видна при включённом модуле `kb`. */
export type ProjectTabId =
  'structure' | 'tasks' | 'about' | 'kb' | 'chat' | 'channel' | 'members' | 'history';

/** Системный порядок вкладок; «Чат» и «Канал» проекта идут парой (#456, ADR-0041). */
export const PROJECT_TAB_IDS: readonly ProjectTabId[] = [
  'structure',
  'tasks',
  'about',
  'kb',
  'chat',
  'channel',
  'members',
  'history',
];

/** id вкладки-списка (сохранённая настройка рамки проекта). */
export function projectViewTabId(viewId: string): string {
  return `view:${viewId}`;
}

/** id — вкладка-список? (сохранённая настройка #435). */
export function isProjectViewTabId(tabId: string): boolean {
  return tabId.startsWith('view:');
}

/** id сохранённой настройки из id вкладки. */
export function savedViewIdOfTab(tabId: string): string | null {
  return isProjectViewTabId(tabId) ? tabId.slice('view:'.length) : null;
}

/** Раскладка по умолчанию: «О проекте» — отдельной областью слева,
 *  остальные вкладки — справа (активная справа — «Структура»). */
export const PROJECT_DEFAULT_GROUPS: readonly (readonly string[])[] = [
  ['about'],
  PROJECT_TAB_IDS.filter((id) => id !== 'about'),
];

/** Где вкладка, если она в СОСЕДНЕЙ области (#1076): «слева»/«справа» в «+». */
export function sideOfTab(state: CardTabsState, groupId: string, tabId: string): string | null {
  const index = state.groups.findIndex((group) => group.tabs.includes(tabId));
  if (index < 0 || state.groups[index]!.id === groupId) return null;
  return index === 0 ? ui.projects.tabsSideLeft : ui.projects.tabsSideRight;
}
