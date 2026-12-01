// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode, RefObject } from 'react';
import type { ScrollIntoViewOptions } from './scroll-jump.js';

/** Стрелка «вниз» ленты (#845): цель — DOM-якорь плашки непрочитанных,
 *  пересчитывается резолвером каждый кадр; синк плашки — ДО чтения якоря. */

const { isVisible, jump, endSmooth } = vi.hoisted(() => ({
  isVisible: vi.fn(),
  jump: vi.fn(),
  endSmooth: vi.fn(),
}));

vi.mock('./scroll-jump.js', () => ({
  isMessageFullyVisible: isVisible,
  scrollMessageIntoView: jump,
  scrollToEndSmooth: endSmooth,
}));

vi.mock('@nodus/ui/components/message-scroller', () => ({
  MessageScrollerButton: ({
    onClick,
    children,
  }: {
    onClick: (event: { preventDefault: () => void }) => void;
    children: ReactNode;
  }) => (
    <button type="button" onClick={() => onClick({ preventDefault })}>
      {children}
    </button>
  ),
}));

const { FeedScrollerButton } = await import('./feed-scroller-button.js');

let prevented = 0;
function preventDefault(): void {
  prevented += 1;
}

function makeViewport(html: string): HTMLElement {
  const viewport = document.createElement('div');
  viewport.innerHTML = html;
  return viewport;
}

const ref = (viewport: HTMLElement | null): RefObject<HTMLElement | null> => ({
  current: viewport,
});

beforeEach(() => {
  isVisible.mockReset();
  isVisible.mockReturnValue(false);
  jump.mockReset();
  endSmooth.mockReset();
  prevented = 0;
});

afterEach(cleanup);

describe('FeedScrollerButton', () => {
  it('беседа: цель — клетка плашки, взятого ПОСЛЕ синка (резолвер живой)', () => {
    const viewport = makeViewport('<div data-divider-for="m4"></div>');
    let synced = false;
    render(
      <FeedScrollerButton
        viewportRef={ref(viewport)}
        unreadCount={2}
        onBeforeNavigate={() => {
          synced = true;
          // Синк переставил плашку: старый узел отсыхает, в DOM — новый.
          viewport.innerHTML = '<div data-divider-for="m5"></div>';
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button'));

    expect(synced).toBe(true);
    expect(isVisible).toHaveBeenCalledTimes(1);
    expect(prevented).toBe(1); // нативная «в конец» выключена
    expect(jump).toHaveBeenCalledTimes(1);
    const [resolver, container, options] = jump.mock.calls[0] as [
      () => HTMLElement | null,
      HTMLElement,
      { align: string; margin: number; behavior: string },
    ];
    expect(container).toBe(viewport);
    expect(options).toMatchObject({ align: 'start', margin: 8, behavior: 'smooth' });
    // Резолвер перезапрашивает якорь и ведёт к новому узлу, а не к захваченному.
    const fresh = viewport.firstElementChild as HTMLElement;
    expect(resolver()).toBe(fresh);
    viewport.innerHTML = '<div data-divider-for="m6"></div>';
    expect(resolver()).toBe(viewport.firstElementChild);
  });

  it('граница уже видна — плавная «в конец» (не мгновенный скролл примитива)', () => {
    isVisible.mockReturnValue(true);
    const viewport = makeViewport('<div data-divider-for="m4"></div>');
    render(<FeedScrollerButton viewportRef={ref(viewport)} unreadCount={1} />);
    fireEvent.click(screen.getByRole('button'));
    expect(jump).not.toHaveBeenCalled();
    expect(endSmooth).toHaveBeenCalledWith(viewport);
    expect(prevented).toBe(1);
  });

  it('без плашки (канал/тред): цель — сообщение firstUnreadId с отступом 48', () => {
    const viewport = makeViewport('<div data-message-id="m7"></div>');
    render(<FeedScrollerButton viewportRef={ref(viewport)} firstUnreadId="m7" />);
    fireEvent.click(screen.getByRole('button'));
    expect(prevented).toBe(1);
    const [resolver, , options] = jump.mock.calls[0] as [
      () => HTMLElement | null,
      HTMLElement,
      { align: string; margin: number; behavior: string },
    ];
    expect(resolver()).toBe(viewport.firstElementChild);
    expect(options).toMatchObject({ align: 'start', margin: 48, behavior: 'smooth' });
  });

  it('цель вне окна ленты (#1134): перелёт ведёт таблица окна, окно следует за экраном', () => {
    // Плашки и строки в DOM нет — цель за окном ленты (виртуализация).
    const viewport = makeViewport('');
    const scrollTarget = vi.fn(() => 5200);
    const afterScroll = vi.fn();
    render(
      <FeedScrollerButton
        viewportRef={ref(viewport)}
        firstUnreadId="m7"
        feedWindow={{ reveal: () => false, scrollTarget, afterScroll }}
      />,
    );
    fireEvent.click(screen.getByRole('button'));
    expect(jump).toHaveBeenCalledTimes(1);
    const [resolver, , options] = jump.mock.calls[0] as [
      () => HTMLElement | null,
      HTMLElement,
      ScrollIntoViewOptions,
    ];
    expect(resolver()).toBeNull(); // живой строки нет — не замирает на полпути
    expect(options).toMatchObject({ align: 'start', margin: 48, behavior: 'smooth' });
    expect(scrollTarget).toHaveBeenCalledWith('m7', { align: 'start', margin: 48 });
    expect(options.flight?.()).toBe(5200);
    expect(options.afterScroll).toBe(afterScroll);
  });

  it('цели нет (всё прочитано) — плавная «в конец», не мгновенный телепорт', () => {
    const viewport = makeViewport('');
    render(<FeedScrollerButton viewportRef={ref(viewport)} />);
    fireEvent.click(screen.getByRole('button'));
    expect(jump).not.toHaveBeenCalled();
    expect(endSmooth).toHaveBeenCalledWith(viewport);
    expect(prevented).toBe(1);
  });

  it('вьюпорта ещё нет (панель не смонтирована) — клик безопасен', () => {
    render(<FeedScrollerButton viewportRef={ref(null)} firstUnreadId="m7" />);
    fireEvent.click(screen.getByRole('button'));
    expect(jump).not.toHaveBeenCalled();
  });

  it('счётчик: 2 — цифра, 120 — «99+», 0 — бейджа нет', () => {
    const viewport = makeViewport('');
    const { rerender } = render(<FeedScrollerButton viewportRef={ref(viewport)} unreadCount={2} />);
    expect(screen.getByText('2')).toBeTruthy();
    rerender(<FeedScrollerButton viewportRef={ref(viewport)} unreadCount={120} />);
    expect(screen.getByText('99+')).toBeTruthy();
    rerender(<FeedScrollerButton viewportRef={ref(viewport)} unreadCount={0} />);
    expect(screen.queryByText('99+')).toBeNull();
  });
});
