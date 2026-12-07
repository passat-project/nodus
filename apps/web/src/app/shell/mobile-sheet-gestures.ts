import { useEffect } from 'react';

const sheet = '[data-mobile-form],[data-mobile-sheet="true"]';

function scrolledInside(target: Element, root: Element): boolean {
  for (let el: Element | null = target; el && el !== root.parentElement; el = el.parentElement) {
    if (el.scrollTop > 0) return true;
  }
  return false;
}

/** Нижний лист закрывается жестом вниз: лист идёт за пальцем и уезжает за край. */
export function useMobileSheetGestures(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let drag: { el: HTMLElement; y: number; time: number; dy: number; active: boolean } | undefined;
    const down = (e: TouchEvent) => {
      drag = undefined;
      const t = e.touches[0];
      if (!t || e.touches.length !== 1 || !(e.target instanceof Element)) return;
      const el = e.target.closest<HTMLElement>(sheet);
      if (!el || el.dataset.state === 'closed') return;
      if (e.target.closest('input, textarea, [contenteditable=true], [role=slider]')) return;
      const nearTop = t.clientY - el.getBoundingClientRect().top < 64;
      if (!nearTop && scrolledInside(e.target, el)) return;
      drag = { el, y: t.clientY, time: e.timeStamp, dy: 0, active: false };
    };
    const move = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!drag || !t) return;
      const dy = t.clientY - drag.y;
      if (!drag.active) {
        if (dy < -6) {
          drag = undefined;
          return;
        }
        if (dy < 10) return;
        drag.active = true;
        drag.el.style.transition = 'none';
      }
      drag.dy = Math.max(0, dy);
      drag.el.style.transform = `translateY(${drag.dy}px)`;
    };
    const up = (e: TouchEvent) => {
      const d = drag;
      drag = undefined;
      if (!d?.active) return;
      const fast = d.dy > 40 && e.timeStamp - d.time < 280;
      const { el } = d;
      if (fast || d.dy > Math.min(140, el.offsetHeight * 0.3)) {
        el.style.transition = 'transform 180ms cubic-bezier(0.4, 0, 1, 1)';
        el.style.transform = 'translateY(100%)';
        el.dataset.swiped = '';
        setTimeout(() => {
          (el.querySelector('[data-slot="select-viewport"]') ?? el).dispatchEvent(
            new KeyboardEvent('keydown', {
              key: 'Escape',
              code: 'Escape',
              bubbles: true,
              cancelable: true,
            }),
          );
        }, 170);
      } else {
        el.style.transition = 'transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)';
        el.style.transform = '';
        setTimeout(() => (el.style.transition = ''), 230);
      }
    };
    document.addEventListener('touchstart', down, { passive: true });
    document.addEventListener('touchmove', move, { passive: true });
    document.addEventListener('touchend', up, { passive: true });
    return () => {
      document.removeEventListener('touchstart', down);
      document.removeEventListener('touchmove', move);
      document.removeEventListener('touchend', up);
    };
  }, [enabled]);
}
