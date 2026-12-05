import { useEffect } from 'react';

import { useSearchStore } from '../../features/search/model/search-store.js';

/**
 * Определяет, что событие клавиатуры — глобальный хоткей `Ctrl+K` / `Cmd+K`
 * (включая русскую раскладку через физический `event.code === 'KeyK'`),
 * отсекая `Ctrl+Shift+K`, `AltGr` (`altKey`), автоповтор (`repeat`) и IME (`isComposing`) (#1264).
 */
export function isSearchShortcutEvent(event: KeyboardEvent): boolean {
  return (
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.shiftKey &&
    !event.repeat &&
    !event.isComposing &&
    (event.code === 'KeyK' || event.key.toLowerCase() === 'k')
  );
}

/** Глобальный слушатель `Ctrl+K` / `Cmd+K` в оболочке портала: открывает/закрывает поиск (#952, #1264). */
export function useSearchShortcut(): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isSearchShortcutEvent(event)) return;
      event.preventDefault();
      useSearchStore.getState().toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, []);
}
