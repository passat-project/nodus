import { useEffect } from 'react';

import { revealTab } from '../../shared/lib/reveal-tab.js';

const overlay =
  '[data-slot="dialog-content"],[data-slot="sheet-content"],[data-mobile-sheet="true"],[data-slot="popover-content"]';
const blocked =
  'input, textarea, select, [contenteditable=true], [role=slider], [data-message-id], [data-no-swipe], video, iframe';

/** Шаг вкладки по жесту: −1 назад, 1 вперёд, 0 — не свайп. */
export function swipeStep(dx: number, dy: number, duration: number, width = 390): number {
  const fast = duration < 300 && Math.abs(dx) > 40;
  const far = Math.abs(dx) > width * 0.28;
  if (!(fast || far) || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  return dx < 0 ? 1 : -1;
}

interface Target {
  tabs: Element;
  panel: HTMLElement;
}

/** Полоса вкладок под пальцем и страница, которая уезжает вместе с жестом. */
function swipeTarget(target: Element): Target | null {
  if (target.closest(blocked)) return null;
  const host = target.closest<HTMLElement>('[data-card-surface],#content');
  if (!host) return null;
  for (let el: Element | null = target; el && el !== host; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(el).overflowX))
      return null;
  }
  const local = host.querySelector('[role=tablist]');
  if (local) {
    let el: Element = local;
    while (el.parentElement && el.parentElement !== host && !el.nextElementSibling)
      el = el.parentElement;
    const panel = el.nextElementSibling;
    return panel instanceof HTMLElement ? { tabs: local, panel } : null;
  }
  if (host.hasAttribute('data-card-surface')) return null;
  const top = document.querySelector('[data-mobile-topbar] nav');
  return top ? { tabs: top, panel: host } : null;
}

function tabItems(tabs: Element) {
  const items = [...tabs.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]')].filter(
    (el) => el.getClientRects().length,
  );
  const index = items.findIndex((el) =>
    el.matches('[aria-selected=true],[aria-current=page],[data-active=true]'),
  );
  return { items, index };
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
const settle = (a: Animation) => Promise.race([a.finished, new Promise((r) => setTimeout(r, 450))]);

interface Drag extends Target {
  x: number;
  y: number;
  time: number;
  dragging: boolean;
  sign?: 1 | -1;
  next?: HTMLElement;
}

/** Свайп влево/вправо листает вкладки: страница идёт за пальцем, новая въезжает и проявляется. */
export function useMobileTabSwipes(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let start: Drag | undefined;
    let busy = false;
    const reset = (panel: HTMLElement) => {
      panel.getAnimations().forEach((a) => a.cancel());
      panel.style.transform = '';
      panel.style.opacity = '';
      panel.style.transition = '';
      panel.style.willChange = '';
      delete document.documentElement.dataset.tabSwiping;
    };
    const move = (e: TouchEvent) => {
      const d = start;
      const t = e.touches[0];
      if (!d || !t) return;
      let dx = t.clientX - d.x;
      const dy = t.clientY - d.y;
      if (!d.dragging) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
          start = undefined;
          return;
        }
        if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        const sign = dx < 0 ? 1 : -1;
        const { items, index } = tabItems(d.tabs);
        const next = index >= 0 ? items[index + sign] : undefined;
        // Крайняя вкладка: жест ничего не делает.
        if (!next) {
          start = undefined;
          return;
        }
        d.dragging = true;
        d.sign = sign;
        d.next = next;
        d.panel.style.transition = 'none';
        d.panel.style.willChange = 'transform, opacity';
        document.documentElement.dataset.tabSwiping = '';
      }
      dx = d.sign === 1 ? Math.min(0, dx) : Math.max(0, dx);
      const w = d.panel.clientWidth || innerWidth;
      d.panel.style.transform = `translateX(${dx}px)`;
      d.panel.style.opacity = String(1 - Math.min(1, Math.abs(dx) / w) * 0.5);
    };
    const finish = async (d: Drag, commit: boolean, dx: number) => {
      busy = true;
      const { panel } = d;
      const w = panel.clientWidth || innerWidth;
      const from = { transform: `translateX(${dx}px)`, opacity: panel.style.opacity || '1' };
      try {
        if (!commit) {
          await settle(
            panel.animate([from, { transform: 'translateX(0)', opacity: 1 }], {
              duration: 200,
              easing: EASE,
            }),
          );
          return;
        }
        await settle(
          panel.animate([from, { transform: `translateX(${-d.sign! * w * 0.35}px)`, opacity: 0 }], {
            duration: 120,
            easing: 'cubic-bezier(0.4, 0, 1, 1)',
            fill: 'forwards',
          }),
        );
        d.next?.click();
        revealTab(d.next);
        await nextFrame();
        await nextFrame();
        panel.getAnimations().forEach((a) => a.cancel());
        panel.style.transform = '';
        panel.style.opacity = '';
        await settle(
          panel.animate(
            [
              { transform: `translateX(${d.sign! * w * 0.25}px)`, opacity: 0 },
              { transform: 'translateX(0)', opacity: 1 },
            ],
            { duration: 240, easing: EASE },
          ),
        );
      } finally {
        reset(panel);
        busy = false;
      }
    };
    const end = (e: TouchEvent) => {
      const d = start;
      start = undefined;
      const t = e.changedTouches[0];
      if (!d?.dragging || !t) return;
      const raw = t.clientX - d.x;
      const dx = d.sign === 1 ? Math.min(0, raw) : Math.max(0, raw);
      const step = swipeStep(dx, t.clientY - d.y, e.timeStamp - d.time, d.panel.clientWidth);
      void finish(d, step === d.sign, dx);
    };
    const cancel = () => {
      const d = start;
      start = undefined;
      if (d?.dragging) void finish(d, false, 0);
    };
    const down = (e: TouchEvent) => {
      start = undefined;
      const t = e.touches[0];
      if (
        busy ||
        !t ||
        e.touches.length !== 1 ||
        !(e.target instanceof HTMLElement || e.target instanceof SVGElement)
      )
        return;
      if (t.clientX < 20 || t.clientX > innerWidth - 20 || document.querySelector(overlay)) return;
      const target = swipeTarget(e.target);
      if (!target) return;
      start = { ...target, x: t.clientX, y: t.clientY, time: e.timeStamp, dragging: false };
      // Слушаем сам элемент под пальцем: если он уйдёт из DOM, touchmove/touchend
      // перестанут всплывать до document — жест не должен зависнуть.
      const el = e.target as HTMLElement;
      const release = () => {
        el.removeEventListener('touchmove', move);
        el.removeEventListener('touchend', onEnd);
        el.removeEventListener('touchcancel', onCancel);
      };
      const onEnd = (ev: TouchEvent) => {
        release();
        end(ev);
      };
      const onCancel = () => {
        release();
        cancel();
      };
      el.addEventListener('touchmove', move, { passive: true });
      el.addEventListener('touchend', onEnd, { passive: true });
      el.addEventListener('touchcancel', onCancel);
    };
    document.addEventListener('touchstart', down, { passive: true });
    return () => document.removeEventListener('touchstart', down);
  }, [enabled]);
}
