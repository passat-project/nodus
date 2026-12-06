import { useSyncExternalStore } from 'react';

import { isDesktopShell } from '../desktop/desktop-bridge.js';

/** Граница переключения мобильного каркаса «Мобильный компаньон» (#1283). */
export const MOBILE_BREAKPOINT_PX = 768;

/** Медиа-запрос мобильного вьюпорта (строго до Tailwind `md:`). */
export const MOBILE_MEDIA_QUERY = '(max-width: 767.98px)';

/** Медиа-запрос грубого сенсорного указателя (телефон/планшет). */
export const COARSE_POINTER_QUERY = '(pointer: coarse)';

/**
 * Безопасно проверяет медиа-запрос в браузере (в jsdom/SSR возвращает false).
 */
function matchMediaQuery(query: string): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(query).matches;
}

/**
 * Подписка на изменения медиа-запроса для `useSyncExternalStore`.
 */
function subscribeMediaQuery(query: string, onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => undefined;
  }
  const mql = window.matchMedia(query);
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }
  // Фолбэк для старых WebKit-движков.
  mql.addListener(onChange);
  return () => mql.removeListener(onChange);
}

/**
 * Синхронная проверка мобильного режима: узкий экран `< 768px` и НЕ десктопная
 * оболочка Tauri (узкое сплит-окно на Windows остаётся десктопным).
 */
export function isMobileViewport(): boolean {
  if (isDesktopShell()) return false;
  return matchMediaQuery(MOBILE_MEDIA_QUERY);
}

/**
 * Синхронная проверка сенсорного указателя (`pointer: coarse`), без привязки
 * к ширине окна (планшеты, телефоны в альбомной ориентации).
 */
export function isCoarsePointer(): boolean {
  if (isDesktopShell()) return false;
  return matchMediaQuery(COARSE_POINTER_QUERY);
}

/**
 * Синхронная проверка «мобильный экран или сенсорный ввод» (используется вне
 * React — например, в `composer-focus.ts` для отключения вечного автофокуса).
 */
export function isTouchOrMobile(): boolean {
  return isMobileViewport() || isCoarsePointer();
}

/**
 * Реактивный хук мобильного вьюпорта (`< 768px`, выключен внутри Tauri).
 */
export function useIsMobile(): boolean {
  return useSyncExternalStore(
    (onStoreChange) => subscribeMediaQuery(MOBILE_MEDIA_QUERY, onStoreChange),
    isMobileViewport,
    () => false,
  );
}

/**
 * Реактивный хук сенсорного указателя (`pointer: coarse`).
 */
export function useIsCoarsePointer(): boolean {
  return useSyncExternalStore(
    (onStoreChange) => subscribeMediaQuery(COARSE_POINTER_QUERY, onStoreChange),
    isCoarsePointer,
    () => false,
  );
}

/**
 * Объединённый хук для тач-аффордансов (long-press шторки, клик по скрепке,
 * отключение hover-зависимостей): срабатывает и на реальных сенсорных экранах,
 * и на узких мобильных вьюпортах в эмуляции/браузере.
 */
export function useIsTouchOrMobile(): boolean {
  const mobile = useIsMobile();
  const coarse = useIsCoarsePointer();
  return mobile || coarse;
}
