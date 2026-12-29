// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type ConversationListItem } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  mutate: vi.fn(),
  isTouchOrMobile: true,
}));

vi.mock('../api/chat-api.js', () => ({
  useUpdateConversation: () => ({ mutate: h.mutate }),
}));
vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsTouchOrMobile: () => h.isTouchOrMobile,
}));
vi.mock('sonner', () => ({
  toast: vi.fn(),
}));

import { ConversationMenu } from './conversation-menu.js';

const mockConv = {
  id: 'conv-1',
  snoozed: false,
  pinned: false,
  muted: false,
  unreadCount: 0,
} as unknown as ConversationListItem;

/** Тесты мобильной шторки действий над беседой по long-press (#1283). */
describe('ConversationMenu (мобильная шторка)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    h.isTouchOrMobile = true;
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  function openByLongPress() {
    const trigger = screen.getByText('Строка чата');
    fireEvent.touchStart(trigger, { touches: [{ clientX: 10, clientY: 10 }] });
    act(() => {
      vi.advanceTimersByTime(500);
    });
  }

  it('открывает AdaptiveSheet по долгому нажатию и выполняет все 4 действия беседы', () => {
    render(
      <ConversationMenu conversation={mockConv}>
        <div>Строка чата</div>
      </ConversationMenu>,
    );

    openByLongPress();
    fireEvent.click(screen.getByRole('button', { name: ui.chat.convMenuViewLater }));
    expect(h.mutate).toHaveBeenCalledWith({ id: 'conv-1', body: { snoozed: true } });

    openByLongPress();
    fireEvent.click(screen.getByRole('button', { name: ui.chat.convMenuPin }));
    expect(h.mutate).toHaveBeenCalledWith({ id: 'conv-1', body: { pinned: true } });

    openByLongPress();
    fireEvent.click(screen.getByRole('button', { name: ui.chat.convMenuMuteSoundOnly }));
    expect(h.mutate).toHaveBeenCalledWith({ id: 'conv-1', body: { muteMode: 'sound_only' } });

    openByLongPress();
    fireEvent.click(screen.getByRole('button', { name: ui.chat.convMenuMuteTomorrow }));
    expect(h.mutate).toHaveBeenCalledWith({
      id: 'conv-1',
      body: { mutedUntil: expect.any(String) },
    });

    openByLongPress();
    fireEvent.click(screen.getByRole('button', { name: ui.chat.convMenuMuteForever }));
    expect(h.mutate).toHaveBeenCalledWith({ id: 'conv-1', body: { muted: true } });

    openByLongPress();
    fireEvent.click(screen.getByRole('button', { name: ui.chat.convMenuHide }));
    expect(h.mutate).toHaveBeenCalledWith(
      { id: 'conv-1', body: { hidden: true } },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  it('прячет «Посмотреть позже» на непрочитанном и показывает «Убрать отметку» у отмеченного (#1960)', () => {
    const view = render(
      <ConversationMenu conversation={{ ...mockConv, unreadCount: 2 }}>
        <div>Строка чата</div>
      </ConversationMenu>,
    );
    openByLongPress();
    expect(screen.queryByRole('button', { name: ui.chat.convMenuViewLater })).toBeNull();
    view.unmount();

    render(
      <ConversationMenu conversation={{ ...mockConv, unreadCount: 0, snoozed: true }}>
        <div>Строка чата</div>
      </ConversationMenu>,
    );
    openByLongPress();
    fireEvent.click(screen.getByRole('button', { name: ui.chat.convMenuUnsnooze }));
    expect(h.mutate).toHaveBeenCalledWith({ id: 'conv-1', body: { snoozed: false } });
    cleanup();

    h.mutate.mockClear();
    render(
      <ConversationMenu conversation={{ ...mockConv, unreadCount: 2, snoozed: true }}>
        <div>Строка чата</div>
      </ConversationMenu>,
    );
    openByLongPress();
    fireEvent.click(screen.getByRole('button', { name: ui.chat.convMenuUnsnooze }));
    expect(h.mutate).toHaveBeenCalledWith({ id: 'conv-1', body: { snoozed: false } });
  });
});
