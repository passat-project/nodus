import { useEffect } from 'react';
import { useRouter } from '@tanstack/react-router';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import {
  attachMobileHistory,
  getMobileStackDepth,
  markMobileStackRoot,
  recordMobileStackPop,
  recordMobileStackPush,
} from './mobile-history-stack.js';

const ACTIVE_LAYER_SELECTOR =
  '[data-slot="dialog-content"]:not([data-state="closed"]),[data-slot="sheet-content"]:not([data-state="closed"]),[data-slot="select-content"]:not([data-state="closed"]),[data-slot="dropdown-menu-content"]:not([data-state="closed"]),[data-slot="popover-content"]:not([data-state="closed"])';

/** Окно (ms), в течение которого повторное «Назад» закрывает приложение/вкладку. */
const EXIT_CONFIRM_WINDOW_MS = 2200;

/** Признак, что текущая запись истории принадлежит вложенному мобильному слою, а не корню. */
function isNestedMobileState(state: {
  nodusOverlay?: boolean;
  nodusAssistant?: boolean;
  nodusMobileCard?: boolean;
  nodusMobileSearch?: boolean;
  nodusMobileChat?: boolean;
  nodusMobileThread?: boolean;
  nodusMobileProject?: boolean;
  nodusProjectDrill?: boolean;
}): boolean {
  return Boolean(
    state.nodusOverlay ||
    state.nodusAssistant ||
    state.nodusMobileCard ||
    state.nodusMobileSearch ||
    state.nodusMobileChat ||
    state.nodusMobileThread ||
    state.nodusMobileProject ||
    state.nodusProjectDrill,
  );
}

/**
 * Защита от случайного закрытия вкладки браузера / PWA на корневом экране (#1283, #1619):
 * - на первом реальном касании экрана (`pointerdown`, при живом user gesture — Chrome
 *   Android не пропускает такие записи!) помечает корневую запись (`nodusExitRoot`) и
 *   кладёт поверх неё якорную запись (`nodusExitGuard`, глубина 0);
 * - любая `replace`-навигация на глубине 0 (переключение корневых вкладок нижней панели
 *   или подвкладок раздела) автоматически сохраняет `nodusExitGuard`, не плодя историю;
 * - дочерние слои (карточки, чат, проект, шторки, поиск, подразделы Меню) пушатся поверх
 *   глубины 0 и закрываются кнопкой «Назад» строго по одному;
 * - откат с `nodusExitGuard` на `nodusExitRoot` показывает тост «Нажмите «Назад» ещё раз,
 *   чтобы выйти»; повторное «Назад» в течение 2.2 сек честно закрывает приложение.
 */
export function useMobileExitGuard(enabled: boolean) {
  const { history } = useRouter();

  useEffect(() => {
    if (!enabled) return;
    const detachHistory = attachMobileHistory(history);
    let armed = Boolean(history.location.state.nodusExitGuard);
    let rootCreated = Boolean(
      history.location.state.nodusExitRoot || history.location.state.nodusExitGuard,
    );
    let confirmUntil = 0;
    let internalMutation = false;

    const armOnGesture = () => {
      if (armed) return;
      if (Date.now() < confirmUntil) {
        // Пользователь передумал выходить и снова коснулся интерфейса — сразу
        // снимаем режим ожидания выхода и ставим якорь заново.
        confirmUntil = 0;
      }
      const { href, state } = history.location;
      if (isNestedMobileState(state) || document.querySelector(ACTIVE_LAYER_SELECTOR)) {
        return;
      }
      // Ставим якорь только на самом дне сессии: при первом касании или после возврата к корню.
      if (rootCreated && !state.nodusExitRoot) return;
      internalMutation = true;
      try {
        if (!state.nodusExitRoot) {
          history.replace(href, { ...state, nodusExitRoot: true });
          history.flush();
        }
        const rootState = history.location.state;
        history.push(href, {
          ...rootState,
          nodusExitRoot: undefined,
          nodusExitGuard: true,
        });
        history.flush();
      } finally {
        internalMutation = false;
      }
      markMobileStackRoot();
      rootCreated = true;
      armed = true;
    };

    const stop = history.subscribe(({ location, action }) => {
      if (internalMutation) return;

      if (action.type === 'PUSH') {
        if (location.state.nodusExitGuard) {
          markMobileStackRoot();
          armed = true;
          return;
        }
        if (armed) {
          recordMobileStackPush(location.state.key);
        }
        return;
      }

      if (action.type === 'REPLACE') {
        // `navigate({ to, replace: true })` в TanStack Router без явного `state` затирает
        // `nodusExitGuard` — восстанавливаем якорь на глубине 0, чтобы защита выхода не терялась.
        if (
          armed &&
          getMobileStackDepth() === 0 &&
          !location.state.nodusExitGuard &&
          !location.state.nodusExitRoot &&
          !isNestedMobileState(location.state)
        ) {
          internalMutation = true;
          try {
            history.replace(location.href, {
              ...location.state,
              nodusExitGuard: true,
            });
            history.flush();
          } finally {
            internalMutation = false;
          }
        }
        return;
      }

      if (action.type === 'BACK' || action.type === 'GO') {
        const consumedByReset = recordMobileStackPop(location.state);
        if (consumedByReset) {
          if (location.state.nodusExitGuard) armed = true;
          return;
        }
        if (location.state.nodusExitGuard) {
          armed = true;
          return;
        }
        if (armed && location.state.nodusExitRoot) {
          armed = false;
          confirmUntil = Date.now() + EXIT_CONFIRM_WINDOW_MS;
          toast(ui.mobile.nav.backAgainToExit, {
            id: 'mobile-exit-guard',
            duration: 2000,
          });
        }
      }
    });

    document.addEventListener('pointerdown', armOnGesture, { capture: true, passive: true });
    return () => {
      document.removeEventListener('pointerdown', armOnGesture, { capture: true });
      stop();
      detachHistory();
    };
  }, [enabled, history]);
}

declare module '@tanstack/react-router' {
  interface HistoryState {
    nodusExitRoot?: boolean;
    nodusExitGuard?: boolean;
    nodusMobileCard?: boolean;
    nodusMobileSearch?: boolean;
    nodusMobileChat?: boolean;
    nodusMobileThread?: boolean;
    nodusMobileProject?: boolean;
    nodusProjectDrill?: boolean;
    nodusProjectDrillDepth?: number;
  }
}
