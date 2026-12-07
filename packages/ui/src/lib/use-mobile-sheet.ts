import * as React from 'react';

const MOBILE_QUERY = '(max-width: 767.98px)';

/** Синхронный снимок: мобильный лист нужен только на `< 768px` и вне Tauri (`data-desktop-shell`). */
function getMobileSheetSnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  if (document.documentElement.hasAttribute('data-desktop-shell')) return false;
  return window.matchMedia(MOBILE_QUERY).matches;
}

/** SSR-заглушка: до гидратации считаем режим десктопным. */
function getMobileSheetServerSnapshot(): boolean {
  return false;
}

/** Подписка на смену ширины экрана и атрибута `data-desktop-shell` на `<html>`. */
function subscribeMobileSheet(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const query = window.matchMedia(MOBILE_QUERY);
  query.addEventListener('change', onStoreChange);
  const observer =
    typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => onStoreChange());
  observer?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-desktop-shell'],
  });
  return () => {
    query.removeEventListener('change', onStoreChange);
    observer?.disconnect();
  };
}

/**
 * Синхронно определяет, нужно ли открывать всплывающие списки и окна
 * (`Select`, `DropdownMenu`, `Popover`, `Dialog`) в виде полноширинной
 * мобильной шторки снизу экрана (Bottom Sheet, #1283).
 *
 * Синхронный `useSyncExternalStore` исключает 1-кадровый прыжок из десктопной
 * геометрии в нижний лист при первом рендере на телефоне. В десктопной оболочке
 * Tauri (`html[data-desktop-shell]`) и на экранах `≥ 768px` всегда возвращает `false`.
 */
export function useMobileSheetMode(): boolean {
  return React.useSyncExternalStore(
    subscribeMobileSheet,
    getMobileSheetSnapshot,
    getMobileSheetServerSnapshot,
  );
}
