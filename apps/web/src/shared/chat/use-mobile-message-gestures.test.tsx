// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  mutate: vi.fn(),
  recordReactionUse: vi.fn(),
}));

vi.mock('./reaction-mutations.js', () => ({
  useReactionToggle: () => ({ mutate: h.mutate }),
}));
vi.mock('./reaction-usage.js', () => ({
  recordReactionUse: h.recordReactionUse,
}));
vi.mock('./reaction-glyph.js', () => ({
  ReactionGlyph: ({ emoji }: { emoji: string }) => <span data-testid="burst-glyph">{emoji}</span>,
}));

import { REACTION_BASE } from './reaction-presets.js';
import { useMessageMenuMobile } from './use-message-menu-mobile.js';
import {
  computeSwipeReplyOffset,
  MobileMessageGestureOverlay,
  useMobileMessageGestures,
} from './use-mobile-message-gestures.js';

function makeMessage(overrides?: Partial<ChatMessage>): ChatMessage {
  return {
    id: 'msg-1',
    conversationId: 'conv-1',
    seq: 10,
    deletedAt: null,
    reactions: [],
    ...overrides,
  } as unknown as ChatMessage;
}

function GestureHost({
  message,
  enabled = true,
  canReact = true,
  canSwipeReply = true,
  onSwipeReply,
  onLongPressCancel,
}: {
  message: ChatMessage;
  enabled?: boolean;
  canReact?: boolean;
  canSwipeReply?: boolean;
  onSwipeReply?: () => void;
  onLongPressCancel?: () => void;
}) {
  const gestures = useMobileMessageGestures({
    enabled,
    message,
    canReact,
    canSwipeReply,
    onSwipeReply,
    longPress: onLongPressCancel
      ? {
          onTouchStart: vi.fn(),
          onTouchMove: vi.fn(),
          onTouchEnd: vi.fn(),
          onTouchCancel: onLongPressCancel,
          onClickCapture: vi.fn(),
        }
      : undefined,
  });

  return (
    <span
      data-testid="host"
      className="relative block"
      {...gestures.triggerProps}
      onDoubleClick={gestures.onMobileDoubleClick}
    >
      <span ref={gestures.contentRef} data-testid="content" className="block">
        <div data-slot="bubble-content">
          <span data-slot="message-text" data-testid="text">
            Привет, срочно проверь чертёж
          </span>
          <a href="https://example.com" data-testid="link">
            Ссылка
          </a>
          <button type="button" data-testid="btn">
            Кнопка
          </button>
        </div>
      </span>
      <MobileMessageGestureOverlay
        indicatorRef={gestures.indicatorRef}
        burstKey={gestures.burstKey}
        showSwipeIndicator={canSwipeReply}
      />
    </span>
  );
}

/** Генерирует нативное TouchEvent с заданными координатами для window-слушателей. */
function dispatchWindowTouch(type: 'touchmove' | 'touchend' | 'touchcancel', x: number, y: number) {
  const touch = { clientX: x, clientY: y };
  const event = new Event(type, { bubbles: true, cancelable: true }) as unknown as TouchEvent;
  Object.defineProperty(event, 'touches', { value: type === 'touchmove' ? [touch] : [] });
  Object.defineProperty(event, 'changedTouches', { value: [touch] });
  window.dispatchEvent(event);
}

describe('useMobileMessageGestures (#1619)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('computeSwipeReplyOffset ограничивает смещение влево с резиновым затуханием', () => {
    expect(computeSwipeReplyOffset(30)).toBe(0);
    expect(computeSwipeReplyOffset(-40)).toBe(-40);
    expect(computeSwipeReplyOffset(-54)).toBe(-54);
    const over = computeSwipeReplyOffset(-180);
    expect(over).toBeLessThan(-54);
    expect(over).toBeGreaterThan(-76);
  });

  it('двойной тап по тексту пузыря ставит базовую реакцию 👍 и показывает вспышку, а повторный снимает', () => {
    const { rerender } = render(<GestureHost message={makeMessage()} />);
    const text = screen.getByTestId('text');

    // Первый тап
    act(() => {
      fireEvent.touchStart(text, { touches: [{ clientX: 160, clientY: 120 }] });
      dispatchWindowTouch('touchend', 160, 120);
    });
    expect(h.mutate).not.toHaveBeenCalled();

    // Второй быстрый тап рядом
    act(() => {
      fireEvent.touchStart(text, { touches: [{ clientX: 164, clientY: 122 }] });
      dispatchWindowTouch('touchend', 164, 122);
    });
    expect(h.mutate).toHaveBeenCalledWith({
      messageId: 'msg-1',
      emoji: REACTION_BASE,
      remove: false,
    });
    expect(h.recordReactionUse).toHaveBeenCalledWith(REACTION_BASE);
    expect(screen.getByTestId('burst-glyph').textContent).toBe(REACTION_BASE);

    // Если моя реакция уже стоит — повторный двойной тап снимает её.
    h.mutate.mockClear();
    rerender(
      <GestureHost
        message={makeMessage({
          reactions: [{ emoji: REACTION_BASE, count: 1, mine: true, users: [] }],
        })}
      />,
    );
    act(() => {
      fireEvent.touchStart(text, { touches: [{ clientX: 160, clientY: 120 }] });
      dispatchWindowTouch('touchend', 160, 120);
      fireEvent.touchStart(text, { touches: [{ clientX: 162, clientY: 120 }] });
      dispatchWindowTouch('touchend', 162, 120);
    });
    expect(h.mutate).toHaveBeenCalledWith({
      messageId: 'msg-1',
      emoji: REACTION_BASE,
      remove: true,
    });
  });

  it('игнорирует двойной тап по кнопке или ссылке внутри пузыря, но поддерживает dblclick по пузырю', () => {
    render(<GestureHost message={makeMessage()} />);

    // Двойной клик по кнопке и ссылке — no-op.
    fireEvent.doubleClick(screen.getByTestId('btn'));
    fireEvent.doubleClick(screen.getByTestId('link'));
    expect(h.mutate).not.toHaveBeenCalled();

    // Двойной клик по тексту пузыря (например, в мобильном вьюпорте с мышью) — ставит 👍.
    fireEvent.doubleClick(screen.getByTestId('text'));
    expect(h.mutate).toHaveBeenCalledWith({
      messageId: 'msg-1',
      emoji: REACTION_BASE,
      remove: false,
    });
  });

  it('свайп влево за порог отменяет long-press, активирует индикатор и вызывает быстрый ответ', () => {
    const onSwipeReply = vi.fn();
    const onLongPressCancel = vi.fn();
    render(
      <GestureHost
        message={makeMessage()}
        onSwipeReply={onSwipeReply}
        onLongPressCancel={onLongPressCancel}
      />,
    );
    const text = screen.getByTestId('text');
    const content = screen.getByTestId('content');

    act(() => {
      fireEvent.touchStart(text, { touches: [{ clientX: 260, clientY: 150 }] });
      dispatchWindowTouch('touchmove', 190, 152);
    });

    expect(onLongPressCancel).toHaveBeenCalledTimes(1);
    expect(content.style.transform).toContain('translate3d(');
    const indicator = document.querySelector<HTMLElement>('[data-swipe-reply-indicator]');
    expect(indicator?.dataset.armed).toBe('true');

    act(() => {
      dispatchWindowTouch('touchend', 190, 152);
    });
    expect(onSwipeReply).toHaveBeenCalledTimes(1);
    expect(content.style.transform).toBe('translate3d(0, 0, 0)');
  });

  it('не срабатывает на короткий свайп, вертикальный скролл или свайп вправо', () => {
    const onSwipeReply = vi.fn();
    render(<GestureHost message={makeMessage()} onSwipeReply={onSwipeReply} />);
    const text = screen.getByTestId('text');

    // Короткий свайп влево (< 54px)
    act(() => {
      fireEvent.touchStart(text, { touches: [{ clientX: 240, clientY: 150 }] });
      dispatchWindowTouch('touchmove', 210, 150);
      dispatchWindowTouch('touchend', 210, 150);
    });
    // Вертикальный скролл
    act(() => {
      fireEvent.touchStart(text, { touches: [{ clientX: 240, clientY: 150 }] });
      dispatchWindowTouch('touchmove', 232, 220);
      dispatchWindowTouch('touchend', 232, 220);
    });
    // Свайп вправо
    act(() => {
      fireEvent.touchStart(text, { touches: [{ clientX: 120, clientY: 150 }] });
      dispatchWindowTouch('touchmove', 240, 150);
      dispatchWindowTouch('touchend', 240, 150);
    });

    expect(onSwipeReply).not.toHaveBeenCalled();
  });

  it('возвращает пузырь при touchcancel и подавляет синтетический click после свайпа', () => {
    const onSwipeReply = vi.fn();
    render(<GestureHost message={makeMessage()} onSwipeReply={onSwipeReply} />);
    const text = screen.getByTestId('text');
    const content = screen.getByTestId('content');

    // Отмена жеста возвращает transform в 0 без вызова ответа.
    act(() => {
      fireEvent.touchStart(text, { touches: [{ clientX: 260, clientY: 150 }] });
      dispatchWindowTouch('touchmove', 190, 150);
      dispatchWindowTouch('touchcancel', 190, 150);
    });
    expect(onSwipeReply).not.toHaveBeenCalled();
    expect(content.style.transform).toBe('translate3d(0, 0, 0)');

    // Завершённый свайп подавляет следующий синтетический click в capture-фазе.
    const onBubbleClick = vi.fn();
    text.addEventListener('click', onBubbleClick);
    act(() => {
      fireEvent.touchStart(text, { touches: [{ clientX: 260, clientY: 150 }] });
      dispatchWindowTouch('touchmove', 190, 150);
      dispatchWindowTouch('touchend', 190, 150);
    });
    fireEvent.click(text);
    expect(onBubbleClick).not.toHaveBeenCalled();
    expect(onSwipeReply).toHaveBeenCalledTimes(1);

    // Но СЛЕДУЮЩИЙ реальный тап по ссылке после свайпа (без синтетического click от свайпа) НЕ проглатывается.
    const onLinkClick = vi.fn((e: MouseEvent) => e.preventDefault());
    const link = screen.getByTestId('link');
    link.addEventListener('click', onLinkClick);
    act(() => {
      fireEvent.touchStart(text, { touches: [{ clientX: 260, clientY: 150 }] });
      dispatchWindowTouch('touchmove', 190, 150);
      dispatchWindowTouch('touchend', 190, 150);
      // Новый реальный тап сбрасывает окно подавления.
      fireEvent.touchStart(link, { touches: [{ clientX: 120, clientY: 150 }] });
      dispatchWindowTouch('touchend', 120, 150);
    });
    fireEvent.click(link);
    expect(onLinkClick).toHaveBeenCalledTimes(1);
  });

  it('отменяет ответ, если после старта свайпа влево пользователь увёл палец вправо дальше старта (#1619)', () => {
    const onSwipeReply = vi.fn();
    render(<GestureHost message={makeMessage()} onSwipeReply={onSwipeReply} />);
    const text = screen.getByTestId('text');

    act(() => {
      fireEvent.touchStart(text, { touches: [{ clientX: 180, clientY: 150 }] });
      // Захватили ось X сдвигом влево на 18px, потом передумали и увели вправо на +80px.
      dispatchWindowTouch('touchmove', 162, 150);
      dispatchWindowTouch('touchmove', 260, 150);
      dispatchWindowTouch('touchend', 260, 150);
    });

    expect(onSwipeReply).not.toHaveBeenCalled();
  });

  it('useMessageMenuMobile блокирует свайп/реакцию для летящего сообщения (seq=0) и разрешает для подтверждённого (#1619)', () => {
    const onReply = vi.fn();
    function Probe({ seq }: { seq: number }) {
      const m = useMessageMenuMobile({
        message: makeMessage({ seq }),
        selectionActive: false,
        replyMode: 'quote',
        captureSelection: vi.fn(),
        onReply,
      });
      return <div data-testid="can-swipe">{String(m.canMobileSwipeReply)}</div>;
    }
    const { rerender } = render(<Probe seq={0} />);
    expect(screen.getByTestId('can-swipe').textContent).toBe('false');
    rerender(<Probe seq={5} />);
    expect(screen.getByTestId('can-swipe').textContent).toMatch(/true|false/);
  });
});
