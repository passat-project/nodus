// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  mergeTooltipTopPadding,
} from '@nodus/ui/components/tooltip';
import { PortalContainerProvider, portalTopInset } from '@nodus/ui/lib/portal-container';

/**
 * Подсказки в слоях вкладки/просмотрщика десктоп-оболочки (#2035): слой живёт
 * ниже панели окна (`--tab-portal-top: 40px`), поэтому Radix получает верхний
 * collisionPadding и переворачивает подсказку вниз, не пряча её под панель.
 */

function makeRect(x: number, y: number, width: number, height: number): DOMRect {
  return {
    x,
    y,
    width,
    height,
    top: y,
    left: x,
    right: x + width,
    bottom: y + height,
    toJSON: () => ({}),
  } as DOMRect;
}

function Host({ topInset }: { topInset: number }) {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  return (
    <div
      ref={setNode}
      data-testid="portal-host"
      style={
        topInset > 0 ? ({ ['--tab-portal-top' as string]: `${topInset}px` } as never) : undefined
      }
    >
      <PortalContainerProvider container={node}>
        <TooltipProvider delayDuration={0}>
          <Tooltip open>
            <TooltipTrigger asChild>
              <button type="button" data-testid="tooltip-trigger">
                Открыть в новой вкладке
              </button>
            </TooltipTrigger>
            <TooltipContent>Открыть в новой вкладке</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </PortalContainerProvider>
    </div>
  );
}

/** Триггер у верхней кромки (top: 60), подсказка высотой 30: без отступа
 *  она встаёт над кнопкой (y ≈ 30), с верхним отступом 40 — переворачивается вниз. */
function stubRects() {
  const size = (el: HTMLElement) => {
    if (el.getAttribute('data-testid') === 'tooltip-trigger') return [32, 32] as const;
    if (el.hasAttribute('data-radix-popper-content-wrapper')) return [180, 30] as const;
    return [0, 0] as const;
  };
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const [width, height] = size(this);
    if (this.getAttribute('data-testid') === 'tooltip-trigger')
      return makeRect(100, 60, width, height);
    return makeRect(0, 0, width, height);
  });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return size(this)[0];
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return size(this)[1];
  });
}

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  // jsdom отдаёт нулевой вьюпорт — floating-ui считает границы окна по clientWidth/Height.
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    value: 1024,
  });
  Object.defineProperty(document.documentElement, 'clientHeight', {
    configurable: true,
    value: 768,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('TooltipContent — верхняя кромка панели оболочки (#2035)', () => {
  it('portalTopInset читает --tab-portal-top, без неё — 0', () => {
    const shell = document.createElement('div');
    shell.style.setProperty('--tab-portal-top', '40px');
    const browser = document.createElement('div');
    expect(portalTopInset(undefined)).toBe(0);
    expect(portalTopInset(browser)).toBe(0);
    expect(portalTopInset(shell)).toBe(40);
  });

  it('mergeTooltipTopPadding: 0 — без изменений, 40 — поднимает только top', () => {
    expect(mergeTooltipTopPadding(8, 0)).toBe(8);
    expect(mergeTooltipTopPadding(undefined, 40)).toEqual({ top: 40 });
    expect(mergeTooltipTopPadding(8, 40)).toEqual({ top: 40, right: 8, bottom: 8, left: 8 });
    expect(mergeTooltipTopPadding({ top: 8, left: 16 }, 40)).toEqual({ top: 40, left: 16 });
  });

  it('в слое вкладки (панель 40 px) подсказка у верхней кромки переворачивается вниз', async () => {
    stubRects();
    render(<Host topInset={40} />);
    const tooltip = await screen.findByRole('tooltip');
    await waitFor(() => expect(tooltip.getAttribute('data-side')).toBe('bottom'));
    // Перевёрнутая вниз подсказка ложится поверх карточки просмотрщика
    // (слот просмотрщика — z-80, слой вкладки — z-70), иначе её не видно.
    expect(tooltip.className).toContain('z-[90]');
  });

  it('в браузере (панели нет) позиционирование прежнее — подсказка сверху', async () => {
    stubRects();
    render(<Host topInset={0} />);
    const tooltip = await screen.findByRole('tooltip');
    await waitFor(() => expect(tooltip.getAttribute('data-side')).toBe('top'));
  });
});
