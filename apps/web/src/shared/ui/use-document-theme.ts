import { useEffect, useState } from 'react';

/** Тема документа, синхронизированная с `data-theme` на корневом `<html>`. */
export type DocumentTheme = 'light' | 'dark';

/** Читает текущую тему документа из DOM (`data-theme="dark"` → `'dark'`). */
function readDocumentTheme(): DocumentTheme {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

/**
 * Реактивный хук текущей темы портала для слоя `shared/` (без импорта
 * `app/shell/shell-store`, соблюдая границу модулей I6): отслеживает атрибут
 * `data-theme` на `<html>` через `MutationObserver`.
 */
export function useDocumentTheme(): DocumentTheme {
  const [theme, setTheme] = useState<DocumentTheme>(readDocumentTheme);

  useEffect(() => {
    setTheme(readDocumentTheme());
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      setTheme(readDocumentTheme());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  return theme;
}
