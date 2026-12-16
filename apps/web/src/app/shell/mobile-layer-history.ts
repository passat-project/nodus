import { useEffect } from 'react';
import { useRouter } from '@tanstack/react-router';

import { isResettingMobileStack, stripExitGuardFlags } from './mobile-history-stack.js';

const SURFACE = ['dialog', 'sheet', 'select', 'dropdown-menu', 'popover', 'context-menu']
  .map((slot) => `[data-slot="${slot}-content"]`)
  .join(',');

/** Читает глубину стека оверлеев из состояния истории роутера. */
function overlayDepthOf(state: { nodusOverlay?: boolean; nodusOverlayDepth?: number }): number {
  if (typeof state.nodusOverlayDepth === 'number') return Math.max(0, state.nodusOverlayDepth);
  return state.nodusOverlay ? 1 : 0;
}

/**
 * Многоуровневая привязка открытых шторок/диалогов к системной кнопке «Назад» (#1283):
 * - каждый новый открытый слой (например, «Фильтры» → «Согласующие» → «Дата») пушит
 *   СВОЮ запись в `router.history` синхронно в микротаске `MutationObserver`, пока активен
 *   реальный тап пользователя (`userActivation`), чтобы Android Chrome не помечал записи
 *   как skippable и не проскакивал их до закрытия вкладки;
 * - нажатие «Назад» снимает ровно один верхний слой одним `Escape` без синтетических
 *   `pushState` из `popstate`;
 * - программное закрытие слоёв крестиком/выбором откатывает ровно лишние записи истории.
 */
export function useMobileLayerHistory(enabled: boolean) {
  const { history } = useRouter();

  useEffect(() => {
    if (!enabled) return;
    let baseHref: string | null = null;
    let pushedDepth = 0;
    let retiring = false;
    let shrinkTimer: ReturnType<typeof setTimeout> | undefined;

    const countLayers = () =>
      [...document.querySelectorAll<HTMLElement>(SURFACE)].filter(
        (el) => el.dataset.state !== 'closed' && !el.hasAttribute('data-mobile-route-layer'),
      ).length;

    const clearShrinkTimer = () => {
      if (shrinkTimer !== undefined) {
        clearTimeout(shrinkTimer);
        shrinkTimer = undefined;
      }
    };

    /**
     * Выравнивает стек записей истории с реальным числом открытых слоёв.
     * Рост глубины пушит немедленно (в пределах жеста пользователя), уменьшение —
     * после короткой паузы, чтобы замена одного диалога другим не дёргала `history.back()`.
     */
    const sync = (immediateShrink: boolean) => {
      if (retiring) return;
      const count = countLayers();
      const { href, state } = history.location;

      if (count > pushedDepth) {
        clearShrinkTimer();
        if (pushedDepth === 0) baseHref = href;
        // Если уже ушли на другой URL — начинаем отсчёт от нового URL.
        if (baseHref !== href) {
          baseHref = href;
          pushedDepth = overlayDepthOf(state);
        }
        while (pushedDepth < count) {
          pushedDepth += 1;
          const current = history.location;
          history.push(current.href, {
            ...stripExitGuardFlags(current.state),
            nodusOverlay: true,
            nodusOverlayDepth: pushedDepth,
          });
          history.flush();
        }
        return;
      }

      if (count < pushedDepth) {
        if (isResettingMobileStack()) {
          clearShrinkTimer();
          pushedDepth = count;
          if (pushedDepth === 0) baseHref = null;
          return;
        }
        if (!immediateShrink) {
          clearShrinkTimer();
          shrinkTimer = setTimeout(() => {
            shrinkTimer = undefined;
            sync(true);
          }, 0);
          return;
        }
        const stateDepth = overlayDepthOf(state);
        if (baseHref && href === baseHref && stateDepth > count) {
          const delta = stateDepth - count;
          retiring = true;
          pushedDepth = count;
          if (pushedDepth === 0) baseHref = null;
          if (delta === 1 || typeof history.go !== 'function') {
            history.back();
          } else {
            history.go(-delta);
          }
        } else {
          pushedDepth = count;
          if (pushedDepth === 0) baseHref = null;
        }
      }
    };

    const stop = history.subscribe(({ location, action }) => {
      if (retiring) {
        retiring = false;
        // Пока шёл программный откат, мог открыться новый слой — досинхронизируем.
        sync(false);
        return;
      }
      if (pushedDepth === 0) return;
      if (baseHref && location.href !== baseHref) {
        clearShrinkTimer();
        pushedDepth = 0;
        baseHref = null;
        return;
      }
      if (action.type !== 'BACK' && action.type !== 'GO') return;

      const nextDepth = overlayDepthOf(location.state);
      if (nextDepth >= pushedDepth) return;

      const steps = pushedDepth - nextDepth;
      pushedDepth = nextDepth;
      if (pushedDepth === 0) baseHref = null;
      clearShrinkTimer();

      const liveLayers = countLayers();
      const toClose = Math.min(steps, Math.max(0, liveLayers - pushedDepth));
      for (let i = 0; i < toClose; i += 1) {
        (document.activeElement ?? document).dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            code: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
      }
    });

    const observer = new MutationObserver((mutations) => {
      const relevant = mutations.some((m) =>
        m.type === 'attributes'
          ? m.target instanceof Element && m.target.matches(SURFACE)
          : [...m.addedNodes, ...m.removedNodes].some(
              (n) => n instanceof Element && (n.matches(SURFACE) || n.querySelector(SURFACE)),
            ),
      );
      if (relevant) sync(false);
    });

    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-state'],
    });
    sync(false);

    return () => {
      clearShrinkTimer();
      observer.disconnect();
      stop();
    };
  }, [enabled, history]);
}

declare module '@tanstack/react-router' {
  interface HistoryState {
    nodusOverlay?: boolean;
    nodusOverlayDepth?: number;
  }
}
