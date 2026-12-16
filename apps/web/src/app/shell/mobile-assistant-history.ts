import { useEffect, useRef } from 'react';
import { useRouter } from '@tanstack/react-router';

import { useAssistantStore } from '../../features/assistant/model/assistant-store.js';
import { isResettingMobileStack, stripExitGuardFlags } from './mobile-history-stack.js';

/**
 * Телефон (#1283): системная кнопка «Назад» закрывает полноэкранного ассистента,
 * не уводя со страницы и не конфликтуя с React StrictMode и вложенными шторками
 * (`useMobileLayerHistory`), так как работает через единый `router.history`.
 */
export function useMobileAssistantHistory(enabled: boolean) {
  const { history } = useRouter();
  const open = useAssistantStore((s) => s.open);
  const setOpen = useAssistantStore((s) => s.setOpen);
  const pushedRef = useRef(false);

  useEffect(() => {
    if (!enabled) {
      pushedRef.current = false;
      return;
    }

    if (open) {
      const { href, state } = history.location;
      if (!state.nodusAssistant) {
        pushedRef.current = true;
        history.push(href, {
          ...stripExitGuardFlags(state),
          nodusAssistant: true,
        });
        history.flush();
      }
    } else if (pushedRef.current) {
      pushedRef.current = false;
      // При сбросе стека нижней навигацией откат записи ассистента уже делает `history.go(-depth)`.
      if (isResettingMobileStack()) return;
      const { state } = history.location;
      // Если закрыли программно (кнопкой X) и поверх нет чужой шторки — откатываем свою запись.
      if (state.nodusAssistant && !state.nodusOverlay) {
        history.back();
      }
    }
  }, [enabled, history, open]);

  useEffect(() => {
    if (!enabled) return;
    return history.subscribe(({ location, action }) => {
      if (action.type !== 'BACK' && action.type !== 'GO') return;
      if (!useAssistantStore.getState().open) return;
      // Вложенная шторка ассистента снимает только `nodusOverlay`, сохраняя `nodusAssistant`.
      if (!location.state.nodusAssistant) {
        pushedRef.current = false;
        setOpen(false);
      }
    });
  }, [enabled, history, setOpen]);
}

declare module '@tanstack/react-router' {
  interface HistoryState {
    nodusAssistant?: boolean;
  }
}
