import type { TabsState } from './tabs-store.js';

/**
 * Снимок вкладок до/после намерения навигации (#1544): нужен, чтобы при
 * блокировке ухода (`NavigationGuard` спрашивает «Уйти без публикации?»)
 * вернуть полосу вкладок к прежней активной вкладке, а после подтверждения
 * применить намерение. `navSeq` не входит в снимок и не откатывается — он
 * монотонный счётчик намерений для контроллера.
 */
export type TabsSnapshot = Pick<TabsState, 'tabs' | 'activeId' | 'histories'>;

interface PendingNavigation {
  before: TabsSnapshot;
  after: TabsSnapshot;
}
let pendingNavigation: PendingNavigation | null = null;

export function snapshotTabs(state: TabsState): TabsSnapshot {
  return {
    tabs: state.tabs.map((tab) => ({ ...tab })),
    activeId: state.activeId,
    histories: Object.fromEntries(
      Object.entries(state.histories).map(([id, history]) => [
        id,
        { entries: [...history.entries], index: history.index },
      ]),
    ),
  };
}

export function rememberPendingNavigation(before: TabsSnapshot, after: TabsState): void {
  pendingNavigation = { before, after: snapshotTabs(after) };
}

export function pendingBefore(): TabsSnapshot | null {
  return pendingNavigation?.before ?? null;
}

export function takePendingBefore(): TabsSnapshot | null {
  if (!pendingNavigation) return null;
  const { before } = pendingNavigation;
  pendingNavigation = null;
  return before;
}

export function takePendingAfter(): TabsSnapshot | null {
  if (!pendingNavigation) return null;
  const { after } = pendingNavigation;
  pendingNavigation = null;
  return after;
}

export function clearPendingNavigation(): void {
  pendingNavigation = null;
}
