// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode, RefObject } from 'react';

/** Стрелка «вниз» ленты (#845): цель — DOM-якорь плашки непрочитанных,
 *  пересчитывается резолвером каждый кадр; синк плашки — ДО чтения якоря. */

const { isVisible, jump, fastEnd, fastMsg } = vi.hoisted(() => ({
  isVisible: vi.fn(),
  jump: vi.fn(),
  fastEnd: vi.fn(),
  fastMsg: vi.fn(),
}));

vi.mock('./scroll-jump.js', () => ({
  isMessageFullyVisible: isVisible,
  scrollMessageIntoView: jump,
  fastJumpToEnd: fastEnd,
  fastJumpToMessage: fastMsg,
}));

vi.mock('@nodus/ui/components/message-scroller', () => ({
  MESSAGE_SCROLLER_BUTTON_SURFACE_CLASS: 'scroller-btn',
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
  fastEnd.mockReset();
  fastMsg.mockReset();
  fastMsg.mockReturnValue(true);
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
    expect(fastEnd).toHaveBeenCalledWith(viewport, null, 'smooth');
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

  it('цель вне окна ленты (#1134): единый Telegram-перелёт через fastJumpToMessage', () => {
    // Плашки и строки в DOM нет — цель за окном ленты (виртуализация).
    const viewport = makeViewport('');
    const feedWindow = {
      reveal: () => false,
      revealTail: () => true,
      restore: () => false,
      mountAround: () => true,
      isTailMounted: () => true,
      scrollTarget: vi.fn(() => 5200),
      afterScroll: vi.fn(),
    };
    render(
      <FeedScrollerButton viewportRef={ref(viewport)} firstUnreadId="m7" feedWindow={feedWindow} />,
    );
    fireEvent.click(screen.getByRole('button'));
    expect(fastMsg).toHaveBeenCalledTimes(1);
    const [container, messageId, win, opts] = fastMsg.mock.calls[0] as [
      HTMLElement,
      string,
      typeof feedWindow,
      { align: string; margin: (node: HTMLElement) => number; findRow: () => HTMLElement | null },
    ];
    expect(container).toBe(viewport);
    expect(messageId).toBe('m7');
    expect(win).toBe(feedWindow);
    expect(opts.align).toBe('start');
    // Отступ зависит от найденного DOM-узла после монтажа окна: плашка — 14, строка — 48.
    const divider = document.createElement('div');
    divider.setAttribute('data-divider-for', 'm7');
    const row = document.createElement('div');
    row.setAttribute('data-message-id', 'm7');
    expect(opts.margin(divider)).toBe(14);
    expect(opts.margin(row)).toBe(48);
  });

  it('далёкая цель: после синка плашки летит к ЖИВОЙ границе, а не к устаревшему id', () => {
    const viewport = makeViewport('');
    const feedWindow = {
      reveal: () => false,
      revealTail: () => true,
      restore: () => false,
      mountAround: vi.fn(() => true),
      isTailMounted: () => true,
      scrollTarget: vi.fn(() => 5200),
      afterScroll: () => undefined,
    };
    let liveId = 'm4';
    function Host() {
      const [id, setId] = useState(liveId);
      liveId = id;
      return (
        <FeedScrollerButton
          viewportRef={ref(viewport)}
          firstUnreadId={id}
          unreadCount={3}
          onBeforeNavigate={() => {
            flushSync(() => setId('m9')); // как в хосте: syncToLive под flushSync
          }}
          feedWindow={feedWindow}
        />
      );
    }
    render(<Host />);
    expect(liveId).toBe('m4');
    fireEvent.click(screen.getByRole('button'));
    expect(liveId).toBe('m9');
    expect(fastMsg).toHaveBeenCalledTimes(1);
    expect(fastMsg.mock.calls[0]![1]).toBe('m9');
  });

  it('цели нет (всё прочитано) — плавная «в конец» через fastJumpToEnd', () => {
    const viewport = makeViewport('');
    render(<FeedScrollerButton viewportRef={ref(viewport)} />);
    fireEvent.click(screen.getByRole('button'));
    expect(jump).not.toHaveBeenCalled();
    expect(fastEnd).toHaveBeenCalledWith(viewport, null, 'smooth');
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

  it('режим непрочитанных обсуждений канала (#1297): показывает стрелку направления, счётчик и вызывает onNavigate', () => {
    const viewport = makeViewport('');
    const onNavigate = vi.fn();
    const { rerender } = render(
      <FeedScrollerButton
        viewportRef={ref(viewport)}
        threadUnread={{ count: 3, direction: 'up', onNavigate }}
      />,
    );
    const btn = screen.getByRole('button');
    expect(btn.getAttribute('data-mode')).toBe('unread-thread');
    expect(btn.getAttribute('data-direction')).toBe('up');
    expect(btn.getAttribute('data-active')).toBe('true');
    expect(screen.getByText('3')).toBeTruthy();

    fireEvent.click(btn);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(fastEnd).not.toHaveBeenCalled();

    // При наличии непрочитанного корневого поста внизу приоритет у обычной стрелки вниз.
    rerender(
      <FeedScrollerButton
        viewportRef={ref(viewport)}
        firstUnreadId="root-9"
        unreadCount={4}
        threadUnread={{ count: 3, direction: 'up', onNavigate }}
      />,
    );
    expect(screen.getByRole('button').getAttribute('data-mode')).toBeNull();
    expect(screen.getByText('4')).toBeTruthy();
  });

  it('цвет счётчика на кнопке соответствует уровню важности (включая quiet → muted)', () => {
    const viewport = makeViewport('');
    const { rerender, container } = render(
      <FeedScrollerButton
        viewportRef={ref(viewport)}
        unreadCount={1}
        unread={{ urgent: 0, important: 0, normal: 0, quiet: 1 }}
      />,
    );
    expect(container.querySelector('[data-slot="count-badge"]')?.className).toContain(
      'bg-badge-muted',
    );
    expect(screen.getByText('1')).toBeTruthy();

    rerender(
      <FeedScrollerButton
        viewportRef={ref(viewport)}
        unreadCount={2}
        unread={{ urgent: 0, important: 2, normal: 0, quiet: 0 }}
      />,
    );
    expect(container.querySelector('[data-slot="count-badge"]')?.className).toContain('bg-danger');

    rerender(
      <FeedScrollerButton
        viewportRef={ref(viewport)}
        unreadCount={3}
        unread={{ urgent: 1, important: 0, normal: 2, quiet: 0 }}
      />,
    );
    expect(container.querySelector('[data-slot="count-badge"]')?.className).toContain('bg-primary');
  });
});
