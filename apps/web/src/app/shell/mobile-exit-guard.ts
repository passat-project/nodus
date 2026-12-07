import { useEffect } from 'react';
import { useRouter } from '@tanstack/react-router';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

const ACTIVE_LAYER_SELECTOR =
  '[data-slot="dialog-content"]:not([data-state="closed"]),[data-slot="sheet-content"]:not([data-state="closed"]),[data-slot="select-content"]:not([data-state="closed"]),[data-slot="dropdown-menu-content"]:not([data-state="closed"]),[data-slot="popover-content"]:not([data-state="closed"])';

/** Окно (ms), в течение которого повторное «Назад» закрывает приложение/вкладку. */
const EXIT_CONFIRM_WINDOW_MS = 2200;

/**
 * Защита от случайного закрытия вкладки браузера / PWA на корневом экране (#1283):
 * - на первом реальном касании экрана (`pointerdown`, при живом user gesture — Chrome
 *   Android не пропускает такие записи!) помечает корневую запись (`nodusExitRoot`) и
 *   кладёт поверх неё якорную запись (`nodusExitGuard`);
 * - когда пользователь кнопкой «Назад» закрыл все шторки/карточки и случайно нажал «Назад»
 *   ещё раз на корневом экране, браузер откатывается с `nodusExitGuard` на `nodusExitRoot`
 *   — вкладка НЕ закрывается, показывается короткий тост «Нажмите «Назад» ещё раз, чтобы выйти»;
 * - повторное «Назад» в течение 2.2 сек честно закрывает вкладку; любое новое касание экрана
 *   возвращает защиту на место.
 */
export function useMobileExitGuard(enabled: boolean) {
  const { history } = useRouter();

  useEffect(() => {
    if (!enabled) return;
    let armed = Boolean(history.location.state.nodusExitGuard);
    let rootCreated = Boolean(
      history.location.state.nodusExitRoot || history.location.state.nodusExitGuard,
    );
    let confirmUntil = 0;

    const armOnGesture = () => {
      if (armed) return;
      if (Date.now() < confirmUntil) {
        // Пользователь передумал выходить и снова коснулся интерфейса — сразу
        // снимаем режим ожидания выхода и ставим якорь заново.
        confirmUntil = 0;
      }
      const { href, state } = history.location;
      if (
        state.nodusOverlay ||
        state.nodusAssistant ||
        state.nodusMobileCard ||
        state.nodusMobileSearch ||
        document.querySelector(ACTIVE_LAYER_SELECTOR)
      ) {
        return;
      }
      // Ставим якорь только на самом дне сессии: при первом касании или после возврата к корню.
      if (rootCreated && !state.nodusExitRoot) return;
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
      rootCreated = true;
      armed = true;
    };

    const stop = history.subscribe(({ location, action }) => {
      if (location.state.nodusExitGuard) {
        armed = true;
        return;
      }
      if (
        (action.type === 'BACK' || action.type === 'GO') &&
        armed &&
        location.state.nodusExitRoot
      ) {
        armed = false;
        confirmUntil = Date.now() + EXIT_CONFIRM_WINDOW_MS;
        toast(ui.mobile.nav.backAgainToExit, {
          id: 'mobile-exit-guard',
          duration: 2000,
        });
      }
    });

    document.addEventListener('pointerdown', armOnGesture, { capture: true, passive: true });
    return () => {
      document.removeEventListener('pointerdown', armOnGesture, { capture: true });
      stop();
    };
  }, [enabled, history]);
}

declare module '@tanstack/react-router' {
  interface HistoryState {
    nodusExitRoot?: boolean;
    nodusExitGuard?: boolean;
    nodusMobileCard?: boolean;
    nodusMobileSearch?: boolean;
  }
}
