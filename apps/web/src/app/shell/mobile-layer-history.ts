import { useEffect } from 'react';
import { useRouter } from '@tanstack/react-router';

const surface = ['dialog', 'sheet', 'select', 'dropdown-menu', 'popover', 'context-menu']
  .map((slot) => `[data-slot="${slot}-content"]`)
  .join(',');

/** One same-URL history entry protects the page, even when opened by a direct link.
 * Radix already arbitrates Escape between nested layers; don't close the draft independently. */
export function useMobileLayerHistory(enabled: boolean) {
  const { history } = useRouter();
  useEffect(() => {
    if (!enabled) return;
    let guarded: string | null = null;
    let retiring = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hasLayer = () =>
      [...document.querySelectorAll<HTMLElement>(surface)].some(
        (el) => el.dataset.state !== 'closed' && !el.hasAttribute('data-mobile-route-layer'),
      );
    const sync = () => {
      const { href, state } = history.location;
      if (hasLayer()) {
        if (guarded || retiring) return;
        guarded = href;
        if (!state.nodusOverlay) {
          history.push(href, { ...state, nodusOverlay: true });
          history.flush();
        }
      } else if (guarded && guarded === href && state.nodusOverlay && !retiring) {
        retiring = true;
        history.back();
      }
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(sync, 0);
    };
    const stop = history.subscribe(({ location, action }) => {
      if (!guarded) return;
      if (location.href !== guarded) {
        guarded = null;
        retiring = false;
        return;
      }
      if (action.type !== 'BACK' && action.type !== 'GO') return;
      if (location.state.nodusOverlay) return;
      guarded = null;
      const dismiss = !retiring && hasLayer();
      retiring = false;
      if (dismiss) {
        (document.activeElement ?? document).dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            code: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
      }
      schedule();
    });
    const observer = new MutationObserver((mutations) => {
      if (
        mutations.some((m) =>
          m.type === 'attributes'
            ? m.target instanceof Element && m.target.matches(surface)
            : [...m.addedNodes, ...m.removedNodes].some(
                (n) => n instanceof Element && (n.matches(surface) || n.querySelector(surface)),
              ),
        )
      )
        schedule();
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-state'],
    });
    sync();
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      stop();
    };
  }, [enabled, history]);
}

declare module '@tanstack/react-router' {
  interface HistoryState {
    nodusOverlay?: boolean;
  }
}
