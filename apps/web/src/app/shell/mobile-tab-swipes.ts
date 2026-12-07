import { useEffect } from 'react';

import { revealTab } from '../../shared/lib/reveal-tab.js';

const OVERLAY =
  '[data-slot="dialog-content"],[data-slot="sheet-content"],[data-mobile-sheet="true"],[data-slot="popover-content"]';
const BLOCKED =
  'input, textarea, select, [contenteditable=true], [role=slider], [data-message-id], [data-no-swipe], [data-tab-pager], video, iframe';

const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const settle = (a: Animation) => Promise.race([a.finished, new Promise((r) => setTimeout(r, 380))]);

/** Шаг вкладки по жесту: −1 назад, 1 вперёд, 0 — не свайп. */
export function swipeStep(dx: number, dy: number, duration: number, width = 390): number {
  const fast = duration < 300 && Math.abs(dx) > 40;
  const far = Math.abs(dx) > width * 0.26;
  if (!(fast || far) || Math.abs(dx) < Math.abs(dy) * 1.4) return 0;
  return dx < 0 ? 1 : -1;
}

interface Target {
  tabs: Element;
  panel: HTMLElement;
}

/** Полоса роут-вкладок раздела и её контентная панель (вне `MobileTabPager`). */
function swipeTarget(target: Element): Target | null {
  if (target.closest(BLOCKED)) return null;
  const host = target.closest<HTMLElement>('[data-card-surface],#content');
  if (!host) return null;
  for (let el: Element | null = target; el && el !== host; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(el).overflowX)) {
      return null;
    }
  }
  const local = host.querySelector('[role=tablist]');
  if (local) {
    let el: Element = local;
    while (el.parentElement && el.parentElement !== host && !el.nextElementSibling) {
      el = el.parentElement;
    }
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

/** Временный оверлей затемнения на панели роут-вкладок (работает одинаково в обеих темах). */
function attachScrim(panel: HTMLElement): HTMLDivElement {
  const scrim = document.createElement('div');
  scrim.setAttribute('aria-hidden', 'true');
  scrim.style.cssText =
    'position:absolute;inset:0;z-index:35;pointer-events:none;background:var(--swipe-scrim);opacity:0;';
  panel.appendChild(scrim);
  return scrim;
}

interface Drag extends Target {
  x: number;
  y: number;
  originX: number;
  time: number;
  dragging: boolean;
  sign?: 1 | -1;
  next?: HTMLElement;
  scrim?: HTMLDivElement;
}

/**
 * Свайп влево/вправо для верхних роут-вкладок разделов (Письма, список Чатов, #1283):
 * внутри карточек сущностей работает двухпанельный `MobileTabPager`, поэтому этот хук
 * игнорирует `[data-tab-pager]` и обеспечивает плавный переход с мягким затемнением
 * (`--swipe-scrim`) для маршрутных списков без зависаний и утечек слушателей.
 */
export function useMobileTabSwipes(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let start: Drag | undefined;
    let busy = false;
    let disposed = false;

    const reset = (panel: HTMLElement, scrim?: HTMLDivElement) => {
      panel.getAnimations().forEach((a) => a.cancel());
      panel.style.transform = '';
      panel.style.transition = '';
      panel.style.willChange = '';
      scrim?.remove();
    };

    const releaseWindow = () => {
      window.removeEventListener('touchmove', move);
      window.removeEventListener('touchend', end);
      window.removeEventListener('touchcancel', cancel);
      window.removeEventListener('blur', cancel);
    };

    const move = (e: TouchEvent) => {
      const d = start;
      if (!d || e.touches.length !== 1) {
        if (d) cancel();
        return;
      }
      const t = e.touches[0]!;
      const rawDx = t.clientX - d.x;
      const dy = t.clientY - d.y;
      if (!d.dragging) {
        if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(rawDx)) {
          start = undefined;
          releaseWindow();
          return;
        }
        if (Math.abs(rawDx) < 10 || Math.abs(rawDx) <= Math.abs(dy) * 1.3) return;
        const sign: 1 | -1 = rawDx < 0 ? 1 : -1;
        const { items, index } = tabItems(d.tabs);
        const next = index >= 0 ? items[index + sign] : undefined;
        if (!next) {
          start = undefined;
          releaseWindow();
          return;
        }
        d.dragging = true;
        d.sign = sign;
        d.next = next;
        d.originX = t.clientX;
        d.time = e.timeStamp;
        d.panel.style.transition = 'none';
        d.panel.style.willChange = 'transform';
        d.scrim = attachScrim(d.panel);
      }
      if (e.cancelable) e.preventDefault();
      const delta = t.clientX - d.originX;
      const dx = d.sign === 1 ? Math.min(0, delta) : Math.max(0, delta);
      const w = d.panel.clientWidth || window.innerWidth;
      const progress = Math.min(1, Math.abs(dx) / Math.max(1, w));
      d.panel.style.transform = `translate3d(${dx}px, 0, 0) scale(${1 - progress * 0.02})`;
      if (d.scrim) d.scrim.style.opacity = String(progress);
    };

    const finish = async (d: Drag, commit: boolean, dx: number) => {
      busy = true;
      const { panel, scrim } = d;
      const w = panel.clientWidth || window.innerWidth;
      const progress = Math.min(1, Math.abs(dx) / Math.max(1, w));
      const fromTransform = `translate3d(${dx}px, 0, 0) scale(${1 - progress * 0.02})`;
      try {
        if (!commit) {
          const anims: Promise<unknown>[] = [
            settle(
              panel.animate(
                [{ transform: fromTransform }, { transform: 'translate3d(0, 0, 0) scale(1)' }],
                {
                  duration: 210,
                  easing: EASE,
                },
              ),
            ),
          ];
          if (scrim) {
            anims.push(
              settle(
                scrim.animate([{ opacity: progress }, { opacity: 0 }], {
                  duration: 210,
                  easing: EASE,
                }),
              ),
            );
          }
          await Promise.all(anims);
          return;
        }
        const outAnims: Promise<unknown>[] = [
          settle(
            panel.animate(
              [
                { transform: fromTransform },
                { transform: `translate3d(${-d.sign! * w * 0.32}px, 0, 0) scale(0.978)` },
              ],
              { duration: 140, easing: EASE, fill: 'forwards' },
            ),
          ),
        ];
        if (scrim) {
          outAnims.push(
            settle(
              scrim.animate([{ opacity: progress }, { opacity: 1 }], {
                duration: 140,
                easing: EASE,
                fill: 'forwards',
              }),
            ),
          );
        }
        await Promise.all(outAnims);
        if (disposed) return;

        d.next?.click();
        revealTab(d.next);
        await nextFrame();
        await nextFrame();
        if (disposed) return;

        panel.getAnimations().forEach((a) => a.cancel());
        panel.style.transform = '';
        const inAnims: Promise<unknown>[] = [
          settle(
            panel.animate(
              [
                { transform: `translate3d(${d.sign! * w * 0.24}px, 0, 0) scale(0.985)` },
                { transform: 'translate3d(0, 0, 0) scale(1)' },
              ],
              { duration: 240, easing: EASE },
            ),
          ),
        ];
        if (scrim) {
          scrim.getAnimations().forEach((a) => a.cancel());
          inAnims.push(
            settle(
              scrim.animate([{ opacity: 0.9 }, { opacity: 0 }], {
                duration: 240,
                easing: EASE,
              }),
            ),
          );
        }
        await Promise.all(inAnims);
      } finally {
        reset(panel, scrim);
        busy = false;
      }
    };

    const end = (e: TouchEvent) => {
      const d = start;
      start = undefined;
      releaseWindow();
      const t = e.changedTouches[0];
      if (!d?.dragging || !t) return;
      const raw = t.clientX - d.originX;
      const dx = d.sign === 1 ? Math.min(0, raw) : Math.max(0, raw);
      const step = swipeStep(dx, t.clientY - d.y, e.timeStamp - d.time, d.panel.clientWidth);
      void finish(d, step === d.sign, dx);
    };

    const cancel = () => {
      const d = start;
      start = undefined;
      releaseWindow();
      if (d?.dragging) void finish(d, false, 0);
    };

    const down = (e: TouchEvent) => {
      // Второй палец во время активного свайпа приходит через touchstart (touches.length >= 2) —
      // мягко откатываем панель и снимаем scrim, а не теряем ссылку на start.
      if (e.touches.length !== 1) {
        if (start) cancel();
        return;
      }
      if (start?.dragging) reset(start.panel, start.scrim);
      start = undefined;
      releaseWindow();
      const t = e.touches[0];
      if (busy || !t || !(e.target instanceof HTMLElement || e.target instanceof SVGElement)) {
        return;
      }
      if (t.clientX < 20 || t.clientX > window.innerWidth - 20 || document.querySelector(OVERLAY)) {
        return;
      }
      const target = swipeTarget(e.target);
      if (!target) return;
      start = {
        ...target,
        x: t.clientX,
        y: t.clientY,
        originX: t.clientX,
        time: e.timeStamp,
        dragging: false,
      };
      window.addEventListener('touchmove', move, { passive: false });
      window.addEventListener('touchend', end, { passive: true });
      window.addEventListener('touchcancel', cancel, { passive: true });
      window.addEventListener('blur', cancel);
    };

    document.addEventListener('touchstart', down, { passive: true });
    return () => {
      disposed = true;
      document.removeEventListener('touchstart', down);
      releaseWindow();
      if (start?.dragging) reset(start.panel, start.scrim);
      start = undefined;
    };
  }, [enabled]);
}
