import { useEffect } from 'react';

import { resolveSheetSwipeAction } from '../../shared/lib/mobile-sheet-swipe-policy.js';

const SHEET_SELECTOR = '[data-mobile-form],[data-mobile-sheet="true"]';
const SHEET_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';

function scrolledInside(target: Element, root: Element): boolean {
  for (let el: Element | null = target; el && el !== root.parentElement; el = el.parentElement) {
    if (el.scrollTop > 0) return true;
  }
  return false;
}

/**
 * Нижний лист закрывается жестом вниз: лист идёт за пальцем и плавно уезжает по кривой iOS sheet.
 * Защищён от `touchcancel`/мультитача и от перехваченного `Escape` (например, вложенный пикер
 * в `ChatCreateDialog` — если лист не закрылся, он мягко возвращается вместо блокировки экрана).
 */
export function useMobileSheetGestures(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let drag:
      | {
          el: HTMLElement;
          y: number;
          originY: number;
          lastY: number;
          lastStepDy: number;
          activeTime: number;
          dy: number;
          active: boolean;
        }
      | undefined;
    const timers = new Set<number>();

    const later = (fn: () => void, ms: number) => {
      const id = window.setTimeout(() => {
        timers.delete(id);
        fn();
      }, ms);
      timers.add(id);
    };

    const snapBack = (el: HTMLElement) => {
      delete el.dataset.swiped;
      el.style.transition = `transform 240ms ${SHEET_EASE}`;
      el.style.transform = '';
      later(() => {
        if (!drag || drag.el !== el) el.style.transition = '';
      }, 250);
    };

    const down = (e: TouchEvent) => {
      // При втором касании (touches.length >= 2) или повторном старте поверх активного жеста
      // сначала откатываем смещённую шторку, чтобы transform не зависал на полпути.
      const prev = drag;
      drag = undefined;
      if (prev?.active) snapBack(prev.el);
      const t = e.touches[0];
      if (!t || e.touches.length !== 1 || !(e.target instanceof Element)) return;
      const el = e.target.closest<HTMLElement>(SHEET_SELECTOR);
      if (!el || el.dataset.state === 'closed') return;
      if (e.target.closest('input, textarea, [contenteditable=true], [role=slider]')) return;
      const nearTop = t.clientY - el.getBoundingClientRect().top < 64;
      if (!nearTop && scrolledInside(e.target, el)) return;
      drag = {
        el,
        y: t.clientY,
        originY: t.clientY,
        lastY: t.clientY,
        lastStepDy: 0,
        activeTime: e.timeStamp,
        dy: 0,
        active: false,
      };
    };

    const move = (e: TouchEvent) => {
      if (!drag) return;
      if (e.touches.length !== 1) {
        const current = drag;
        drag = undefined;
        if (current.active) snapBack(current.el);
        return;
      }
      const t = e.touches[0]!;
      const dy = t.clientY - drag.y;
      if (!drag.active) {
        if (dy < -6) {
          drag = undefined;
          return;
        }
        if (dy < 10) return;
        drag.active = true;
        drag.originY = t.clientY;
        drag.lastY = t.clientY;
        drag.lastStepDy = 0;
        drag.activeTime = e.timeStamp;
        drag.el.style.transition = 'none';
      }
      drag.lastStepDy = t.clientY - drag.lastY;
      drag.lastY = t.clientY;
      drag.dy = Math.max(0, t.clientY - drag.originY);
      drag.el.style.transform = `translate3d(0, ${drag.dy}px, 0)`;
    };

    const cancel = () => {
      const d = drag;
      drag = undefined;
      if (d?.active) snapBack(d.el);
    };

    const up = (e: TouchEvent) => {
      const d = drag;
      drag = undefined;
      if (!d?.active) return;
      const dt = Math.max(1, e.timeStamp - d.activeTime);
      const velocity = d.dy / dt;
      const { el } = d;
      const action = resolveSheetSwipeAction({
        sheet: el,
        dy: d.dy,
        velocity,
        lastStepDy: d.lastStepDy,
      });
      if (action === 'dismiss-keyboard') {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        snapBack(el);
        return;
      }
      if (action === 'close') {
        const remaining = Math.max(80, el.offsetHeight - d.dy);
        const duration = Math.max(
          140,
          Math.min(220, Math.round(remaining / Math.max(velocity, 1.2))),
        );
        el.style.transition = `transform ${duration}ms ${SHEET_EASE}`;
        el.style.transform = 'translate3d(0, 100%, 0)';
        el.dataset.swiped = '';
        later(() => {
          const target = el.querySelector('[data-slot="select-viewport"]') ?? el;
          target.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: 'Escape',
              code: 'Escape',
              bubbles: true,
              cancelable: true,
            }),
          );
          // Страховка от перехваченного Escape (вложенный пикер внутри диалога):
          // если лист остался открыт, возвращаем его на экран вместо блокировки интерфейса.
          later(() => {
            if (el.isConnected && el.dataset.state !== 'closed') {
              snapBack(el);
            }
          }, 50);
        }, duration);
      } else {
        snapBack(el);
      }
    };

    document.addEventListener('touchstart', down, { passive: true });
    document.addEventListener('touchmove', move, { passive: true });
    document.addEventListener('touchend', up, { passive: true });
    document.addEventListener('touchcancel', cancel, { passive: true });
    window.addEventListener('blur', cancel);
    return () => {
      document.removeEventListener('touchstart', down);
      document.removeEventListener('touchmove', move);
      document.removeEventListener('touchend', up);
      document.removeEventListener('touchcancel', cancel);
      window.removeEventListener('blur', cancel);
      for (const id of timers) window.clearTimeout(id);
      timers.clear();
      if (drag?.active) {
        drag.el.style.transform = '';
        drag.el.style.transition = '';
      }
    };
  }, [enabled]);
}
