// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RouteGraphEdge } from '../lib/project-route-geometry.js';
import { RoutePulseLayer } from './project-route-pulse.js';

const EDGE: RouteGraphEdge = {
  key: 'st-2->st-3',
  fromId: 'st-2',
  toId: 'st-3',
  transitionIds: ['tr-1'],
  side: 'right',
  allBlocked: false,
  points: [
    { x: 100, y: 50 },
    { x: 300, y: 50 },
  ],
  d: 'M 100 50 L 300 50',
  length: 200,
  start: { x: 100, y: 50 },
  end: { x: 300, y: 50 },
};

let rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
let nextRafId = 1;
const cancelSpy = vi.fn();

beforeEach(() => {
  rafQueue = [];
  nextRafId = 1;
  cancelSpy.mockReset();
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    const id = nextRafId++;
    rafQueue.push({ id, cb });
    return id;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    cancelSpy(id);
    rafQueue = rafQueue.filter((item) => item.id !== id);
  });
  Object.defineProperty(SVGElement.prototype, 'getTotalLength', {
    configurable: true,
    value: () => 200,
  });
  Object.defineProperty(SVGElement.prototype, 'getPointAtLength', {
    configurable: true,
    value: (len: number) => ({ x: 100 + len, y: 50 }),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Выполняет последний запланированный кадр rAF с заданным штампом времени. */
function stepRaf(now: number) {
  const next = rafQueue.shift();
  expect(next).toBeDefined();
  next?.cb(now);
}

describe('RoutePulseLayer (#856)', () => {
  it('прорисовывает связь и двигает импульс по циклу наведения, очищая rAF на unmount', () => {
    const { container, unmount } = render(
      <svg>
        <RoutePulseLayer edge={EDGE} blocked={false} firing={false} />
      </svg>,
    );

    const path = container.querySelector('path')!;
    const circles = container.querySelectorAll('circle');
    const dot = circles[1]!;

    // Старт цикла, разгон и переход через середину трассы.
    stepRaf(1000);
    stepRaf(1600);
    expect(Number(path.style.strokeDashoffset)).toBeLessThan(1);
    expect(Number(dot.getAttribute('cx'))).toBeGreaterThan(100);
    expect(dot.style.opacity).toBe('1');

    // Фаза паузы между циклами — точка скрывается.
    stepRaf(2300);
    expect(dot.style.opacity).toBe('0');

    unmount();
    expect(cancelSpy).toHaveBeenCalled();
  });

  it('завершает rAF-цикл после пробега импульса при firing=true', () => {
    const { container } = render(
      <svg>
        <RoutePulseLayer edge={EDGE} blocked={false} firing />
      </svg>,
    );

    const path = container.querySelector('path')!;
    stepRaf(1000);
    stepRaf(1150);
    expect(rafQueue.length).toBeGreaterThan(0);

    // По истечении FIRE_PULSE_S трасса полностью прорисована и цикл останавливается.
    stepRaf(1500);
    expect(path.style.strokeDashoffset).toBe('0');
    expect(rafQueue).toHaveLength(0);
  });

  it('для заблокированной связи или prefers-reduced-motion рисует статичную линию без rAF', () => {
    const { container, rerender } = render(
      <svg>
        <RoutePulseLayer edge={EDGE} blocked firing={false} />
      </svg>,
    );
    expect(container.querySelector('path')?.style.strokeDashoffset).toBe('0');
    expect(rafQueue).toHaveLength(0);

    const prevMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: true }),
    });
    try {
      rerender(
        <svg>
          <RoutePulseLayer edge={EDGE} blocked={false} firing={false} />
        </svg>,
      );
      expect(container.querySelector('path')?.style.strokeDashoffset).toBe('0');
      expect(rafQueue).toHaveLength(0);
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: prevMatchMedia,
      });
    }
  });
});
