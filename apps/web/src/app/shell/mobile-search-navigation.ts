import { useNavigate, useRouterState } from '@tanstack/react-router';

import { useSearchStore } from '../../features/search/model/search-store.js';
import { stripExitGuardFlags } from './mobile-history-stack.js';

/** В истории только признак слоя, не текст рабочего запроса. Карточка поверх него сохраняет контекст выдачи. */
export function useMobileSearchNavigation(mobile: boolean, covered: boolean) {
  const navigate = useNavigate();
  const marked = useRouterState({ select: (s) => s.location.search.mobileSearch === true });
  function open() {
    const search = useSearchStore.getState();
    search.close();
    search.resetFilters();
    void navigate({
      to: '.',
      search: (prev) => ({ ...prev, mobileSearch: true }),
      state: (prev) => ({
        ...stripExitGuardFlags(prev),
        nodusMobileSearch: true,
      }),
    });
  }
  function close() {
    const state = window.history.state as {
      nodusMobileSearch?: boolean;
      nodusOverlay?: boolean;
    } | null;
    if (state?.nodusMobileSearch && !state.nodusOverlay) {
      window.history.back();
    } else {
      void navigate({
        to: '.',
        replace: true,
        search: (prev) => ({ ...prev, mobileSearch: undefined }),
      });
    }
  }
  return { open, layer: mobile && marked ? { visible: !covered, close } : undefined };
}
