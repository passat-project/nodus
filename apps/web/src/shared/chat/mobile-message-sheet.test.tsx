// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Copy, Trash2 } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  mutate: vi.fn(),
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

import { MobileMessageSheet } from './mobile-message-sheet.js';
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
});
