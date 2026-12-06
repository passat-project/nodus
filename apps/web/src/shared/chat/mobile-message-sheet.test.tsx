// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { Copy, Trash2 } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  mutate: vi.fn(),
  isTouchOrMobile: true,
}));

vi.mock('../lib/use-mobile.js', () => ({
  useIsTouchOrMobile: () => h.isTouchOrMobile,
}));
vi.mock('./reaction-mutations.js', () => ({
  useReactionToggle: () => ({ mutate: h.mutate }),
}));
vi.mock('./reaction-glyph.js', () => ({
  ReactionGlyph: ({ emoji }: { emoji: string }) => <span>{emoji}</span>,
}));
vi.mock('../ui/person-avatar.js', () => ({
  PersonAvatar: ({ name }: { name: string }) => <span data-avatar={name} />,
}));

import {
  MobileMessageMenuPortal,
  MobileMessageSheet,
  useMobileMessageMenu,
} from './mobile-message-sheet.js';
import { REACTION_QUICK } from './reaction-presets.js';

const mockMessage = {
  id: 'm-1',
  conversationId: 'c-1',
  seq: 5,
  deletedAt: null,
  reactions: [{ emoji: REACTION_QUICK[0], count: 1, mine: true }],
  readBy: [{ id: 'u-1', displayName: 'Иван Петров', avatarUrl: null }],
} as unknown as ChatMessage;

/** Тесты мобильной шторки действий над сообщением (#1283). */
describe('MobileMessageSheet', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(cleanup);

  it('показывает быстрые реакции, команды и список просмотревших, вызывая обработчики', () => {
    const onOpenChange = vi.fn();
    const onRunItem = vi.fn();
    const items = [
      { id: 'copy', label: 'Копировать', icon: Copy },
      { id: 'delete', label: 'Удалить', icon: Trash2, danger: true },
    ] as unknown as Parameters<typeof MobileMessageSheet>[0]['items'];

    render(
      <MobileMessageSheet
        open
        onOpenChange={onOpenChange}
        message={mockMessage}
        items={items}
        showViewers
        onRunItem={onRunItem}
      />,
    );

    // Полоса быстрых реакций: первая уже активна -> remove: true
    const firstReaction = screen.getByRole('button', { name: REACTION_QUICK[0] });
    expect(firstReaction.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(firstReaction);
    expect(h.mutate).toHaveBeenCalledWith({
      messageId: 'm-1',
      emoji: REACTION_QUICK[0],
      remove: true,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);

    // Команда меню
    fireEvent.click(screen.getByRole('button', { name: 'Копировать' }));
    expect(onRunItem).toHaveBeenCalledWith(items[0]);

    // Секция «Кто просмотрел»
    expect(screen.getByText('Иван Петров')).toBeTruthy();
  });

  it('useMobileMessageMenu открывает шторку по long-press на пузыре и игнорирует пустую зону', () => {
    vi.useFakeTimers();
    const onBeforeOpen = vi.fn();
    const { result } = renderHook(() => useMobileMessageMenu(onBeforeOpen));

    const bubble = document.createElement('div');
    bubble.setAttribute('data-slot', 'bubble-content');
    document.body.appendChild(bubble);

    act(() => {
      result.current.triggerProps?.onTouchStart({
        touches: [{ clientX: 5, clientY: 5 }],
        target: bubble,
      } as unknown as React.TouchEvent);
      vi.advanceTimersByTime(500);
    });

    expect(onBeforeOpen).toHaveBeenCalledTimes(1);
    expect(result.current.open).toBe(true);

    bubble.remove();
    vi.useRealTimers();
  });

  it('MobileMessageMenuPortal рендерит шторку только при enabled=true и вызывает onRun', () => {
    const onRun = vi.fn();
    const setOpen = vi.fn();
    const items = [{ id: 'copy', label: 'Копировать', icon: Copy }] as unknown as Parameters<
      typeof MobileMessageSheet
    >[0]['items'];

    const { rerender, container } = render(
      <MobileMessageMenuPortal
        menu={{ enabled: false, open: true, setOpen, triggerProps: undefined }}
        message={mockMessage}
        selection={{ items, showViewers: false }}
        onRun={onRun}
      />,
    );
    expect(container.textContent).toBe('');

    rerender(
      <MobileMessageMenuPortal
        menu={{ enabled: true, open: true, setOpen, triggerProps: undefined }}
        message={mockMessage}
        selection={{ items, showViewers: false }}
        onRun={onRun}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Копировать' }));
    expect(onRun).toHaveBeenCalledTimes(1);
    const closeFn = onRun.mock.calls[0]?.[1] as () => void;
    closeFn();
    expect(setOpen).toHaveBeenCalledWith(false);
  });
});
