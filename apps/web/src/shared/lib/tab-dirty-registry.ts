import { useSyncExternalStore } from 'react';

/**
 * Глобальный императивный реестр несохранённых правок и обработчиков очистки вкладок (#1992).
 *
 * Почему императивный, а не `useEffect` с cleanup:
 * В React 19 `<Activity mode="hidden">` при скрытии вкладки запускает cleanup всех `useEffect`.
 * Если сбрасывать `dirty` в cleanup эффекта, переключение вкладки стёрло бы признак
 * несохранённой статьи БЗ или маршрута, ломая защиту от усыпления (Sleeping Tabs) и
 * подтверждение при закрытии `✕`. Поэтому источники вызывают `setTabDirty(tabId, sourceId, bool)`
 * императивно при изменении/сохранении, а полная зачистка вкладки идёт через `disposeTabResources(tabId)`.
 */

const dirtyByTab = new Map<string, Set<string>>();
const disposeCallbacks = new Map<string, Set<() => void>>();
const listeners = new Set<() => void>();
let snapshotVersion = 0;

function notify(): void {
  snapshotVersion += 1;
  for (const fn of [...listeners]) fn();
}

/** Императивно устанавливает или снимает признак несохранённых правок для источника вкладки. */
export function setTabDirty(tabId: string, sourceId: string, dirty: boolean): void {
  const existing = dirtyByTab.get(tabId);
  if (dirty) {
    if (existing?.has(sourceId)) return;
    const set = existing ?? new Set<string>();
    set.add(sourceId);
    dirtyByTab.set(tabId, set);
    notify();
    return;
  }
  if (!existing?.delete(sourceId)) return;
  if (existing.size === 0) dirtyByTab.delete(tabId);
  notify();
}

/** Проверяет, есть ли у конкретной вкладки несохранённые правки или активное редактирование. */
export function isTabDirty(tabId: string): boolean {
  return (dirtyByTab.get(tabId)?.size ?? 0) > 0;
}

/** Проверяет, активен ли конкретный dirty-источник (`office-edit`, `kb-editor` и др.) на вкладке. */
export function isTabDirtySource(tabId: string, sourceId: string): boolean {
  return dirtyByTab.get(tabId)?.has(sourceId) ?? false;
}

/** Проверяет, есть ли несохранённые правки хотя бы на одной вкладке окна (для `beforeunload`). */
export function hasAnyDirtyTab(): boolean {
  for (const set of dirtyByTab.values()) {
    if (set.size > 0) return true;
  }
  return false;
}

/** Подписка на изменение dirty-состояния вкладок. */
export function subscribeTabDirty(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** React-хук реактивной проверки `isTabDirty(tabId)`. */
export function useTabDirty(tabId: string): boolean {
  useSyncExternalStore(
    subscribeTabDirty,
    () => snapshotVersion,
    () => 0,
  );
  return isTabDirty(tabId);
}

/**
 * Регистрирует обработчик окончательной очистки ресурса вкладки (вызывается при
 * закрытии, усыплении, перезагрузке вкладки или logout, но НЕ при простом скрытии `<Activity>`).
 * Возвращает функцию снятия регистрации.
 */
export function onTabDispose(tabId: string, callback: () => void): () => void {
  const set = disposeCallbacks.get(tabId) ?? new Set<() => void>();
  set.add(callback);
  disposeCallbacks.set(tabId, set);
  return () => {
    const current = disposeCallbacks.get(tabId);
    if (!current) return;
    current.delete(callback);
    if (current.size === 0) disposeCallbacks.delete(tabId);
  };
}

/** Запускает все обработчики очистки вкладки и снимает её dirty-флаги. */
export function disposeTabResources(tabId: string): void {
  const callbacks = disposeCallbacks.get(tabId);
  disposeCallbacks.delete(tabId);
  if (callbacks) {
    for (const cb of [...callbacks]) {
      try {
        cb();
      } catch {
        // Ошибка очистки одного ресурса не должна мешать освобождению остальных.
      }
    }
  }
  if (dirtyByTab.delete(tabId)) notify();
}

/** Полная очистка всех вкладок (при logout / смене пользователя / в тестах). */
export function clearAllTabDirtyAndDispose(): void {
  for (const tabId of [...disposeCallbacks.keys()]) {
    disposeTabResources(tabId);
  }
  if (dirtyByTab.size > 0) {
    dirtyByTab.clear();
    notify();
  }
}
