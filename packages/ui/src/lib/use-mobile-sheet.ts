import * as React from 'react';

const MOBILE_QUERY = '(max-width: 767.98px)';

/**
 * Определяет, нужно ли открывать всплывающие списки (`Select`, `DropdownMenu`)
 * в виде полноширинной мобильной шторки снизу экрана (Bottom Sheet, #1283).
 * В десктопной оболочке Tauri (`html[data-desktop-shell]`) и на экранах `≥ 768px`
 * всегда возвращает `false`.
 */
export function useMobileSheetMode(): boolean {
  const [mobile, setMobile] = React.useState(false);

  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(MOBILE_QUERY);
    const sync = () => {
      const desktopShell = document.documentElement.hasAttribute('data-desktop-shell');
      setMobile(!desktopShell && query.matches);
    };
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);

  return mobile;
}
