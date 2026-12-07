import type { PortalTab, TabHistory } from './tabs-store.js';

/**
 * Результат санации сохранённых вкладок: `null` означает, что все вкладки и их
 * истории валидны и состояние стора менять не нужно (без лишних перерисовок).
 */
export interface SanitizedTabsResult {
  tabs: PortalTab[];
  activeId: string;
  histories: Record<string, TabHistory>;
}

/**
 * Очищает историю одной вкладки от адресов удалённых/неизвестных маршрутов,
 * сохраняя указатель `index` на текущем `currentUrl`. Если все записи валидны
 * и индекс совпадает с `currentUrl`, возвращает исходный объект (для быстрой
 * проверки неизменности по ссылке).
 */
function sanitizeHistory(
  history: TabHistory,
  currentUrl: string,
  isValidUrl: (url: string) => boolean,
): TabHistory {
  const entries: string[] = [];
  let validUpToIndex = 0;

  for (let i = 0; i < history.entries.length; i += 1) {
    const entry = history.entries[i];
    if (entry === undefined || !isValidUrl(entry)) continue;
    entries.push(entry);
    if (i <= history.index) validUpToIndex += 1;
  }

  if (entries.length === 0) {
    return { entries: [currentUrl], index: 0 };
  }

  let nextIndex = Math.max(0, Math.min(entries.length - 1, validUpToIndex - 1));
  if (entries[nextIndex] !== currentUrl) {
    const exact = entries.lastIndexOf(currentUrl);
    if (exact >= 0) nextIndex = exact;
    else return { entries: [currentUrl], index: 0 };
  }

  if (entries.length === history.entries.length && nextIndex === history.index) {
    return history;
  }
  return { entries, index: nextIndex };
}

/**
 * Вычищает из стора вкладок устаревшие или битые адреса (например после
 * удаления/перемещения раздела вроде `/employees` или `/kb`, #1290):
 * - удаляет все невалидные вкладки (включая закреплённые, у которых нет `×`);
 * - чистит истории оставшихся вкладок, чтобы «Назад/Вперёд» не вели в 404;
 * - если активная вкладка удалена, активирует ближайшую выжившую (слева,
 *   иначе справа);
 * - если не осталось ни одной живой вкладки, создаёт одну новую на `fallbackUrl`.
 */
export function computeSanitizedTabs(
  state: {
    tabs: PortalTab[];
    activeId: string | null;
    histories: Record<string, TabHistory>;
  },
  isValidUrl: (url: string) => boolean,
  fallbackUrl: string,
  makeTabId: () => string,
): SanitizedTabsResult | null {
  if (state.tabs.length === 0) return null;

  const validTabs = state.tabs.filter((tab) => isValidUrl(tab.url));
  if (validTabs.length === 0) {
    const id = makeTabId();
    return {
      tabs: [{ id, url: fallbackUrl, pinned: false }],
      activeId: id,
      histories: { [id]: { entries: [fallbackUrl], index: 0 } },
    };
  }

  const validIds = new Set(validTabs.map((tab) => tab.id));
  let nextActiveId = state.activeId;
  if (!nextActiveId || !validIds.has(nextActiveId)) {
    const oldIndex = state.tabs.findIndex((tab) => tab.id === state.activeId);
    let left: PortalTab | undefined;
    for (let i = oldIndex - 1; i >= 0; i -= 1) {
      const candidate = state.tabs[i];
      if (candidate && validIds.has(candidate.id)) {
        left = candidate;
        break;
      }
    }
    const right =
      oldIndex >= 0
        ? state.tabs.slice(oldIndex + 1).find((tab) => validIds.has(tab.id))
        : undefined;
    nextActiveId = (left ?? right ?? validTabs[0])!.id;
  }

  let historiesChanged = false;
  const nextHistories: Record<string, TabHistory> = {};
  for (const tab of validTabs) {
    const existing = state.histories[tab.id];
    if (!existing) continue;
    const cleaned = sanitizeHistory(existing, tab.url, isValidUrl);
    if (cleaned !== existing) historiesChanged = true;
    nextHistories[tab.id] = cleaned;
  }
  if (Object.keys(state.histories).length !== Object.keys(nextHistories).length) {
    historiesChanged = true;
  }

  if (
    validTabs.length === state.tabs.length &&
    nextActiveId === state.activeId &&
    !historiesChanged
  ) {
    return null;
  }

  return { tabs: validTabs, activeId: nextActiveId, histories: nextHistories };
}
