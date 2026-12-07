import { useEffect } from 'react';

import { useAssistantStore } from '../../features/assistant/model/assistant-store.js';

const KEY = 'nodusAssistant';

/** Телефон (#1283): системная «Назад» закрывает окно ассистента, а не уводит со страницы. */
export function useMobileAssistantHistory(enabled: boolean) {
  const open = useAssistantStore((s) => s.open);
  const setOpen = useAssistantStore((s) => s.setOpen);
  useEffect(() => {
    if (!enabled || !open) return;
    if (!(window.history.state as Record<string, unknown> | null)?.[KEY]) {
      window.history.pushState({ ...(window.history.state ?? {}), [KEY]: true }, '');
    }
    const onPop = () => {
      if (!(window.history.state as Record<string, unknown> | null)?.[KEY]) setOpen(false);
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      if ((window.history.state as Record<string, unknown> | null)?.[KEY]) window.history.back();
    };
  }, [enabled, open, setOpen]);
}
