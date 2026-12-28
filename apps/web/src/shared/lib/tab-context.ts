import * as React from 'react';

/** Идентификатор «браузерной» псевдо-вкладки, когда портал открыт вне десктоп-оболочки. */
export const BROWSER_TAB_ID = 'browser';

interface TabContextValue {
  /** Уникальный ID вкладки портала (или `BROWSER_TAB_ID` в обычном браузере). */
  tabId: string;
  /** `true`, если вкладка сейчас видима пользователю (не скрыта в `<Activity mode="hidden">`). */
  isActive: boolean;
}

const TabContext = React.createContext<TabContextValue>({
  tabId: BROWSER_TAB_ID,
  isActive: true,
});

/** Провайдер контекста вкладки для `TabShellPane` и `TabViewerKeepAliveHost` (#1992). */
export function TabContextProvider({
  tabId,
  isActive,
  children,
}: {
  tabId: string;
  isActive: boolean;
  children: React.ReactNode;
}) {
  const value = React.useMemo(() => ({ tabId, isActive }), [tabId, isActive]);
  return React.createElement(TabContext.Provider, { value }, children);
}

/** Возвращает ID текущей вкладки (`'browser'` в обычном веб-браузере). */
export function useTabId(): string {
  return React.useContext(TabContext).tabId;
}

/** Возвращает `true`, если текущая вкладка активна (видима). */
export function useIsTabActive(): boolean {
  return React.useContext(TabContext).isActive;
}

/** Геттер множества смонтированных вкладок (регистрируется рантаймом вкладок в десктопе). */
let mountedTabsChecker: ((tabId: string) => boolean) | null = null;

/** Регистрирует проверку «вкладка ещё смонтирована в `mountedIds`» (защита от ложного unmount в `<Activity>`). */
export function registerMountedTabsChecker(checker: ((tabId: string) => boolean) | null): void {
  mountedTabsChecker = checker;
}

/**
 * Возвращает `true`, если вкладка всё ещё находится в пуле живых (`mountedIds`).
 * Вне десктоп-рантайма возвращает `false` (обычный unmount React).
 */
export function isTabMounted(tabId: string): boolean {
  if (tabId === BROWSER_TAB_ID || !mountedTabsChecker) return false;
  return mountedTabsChecker(tabId);
}
