// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
  ReactionGlyph: ({ emoji }: { emoji: string }) => <span>{emoji}</span>,
}));

import { REACTION_BASE } from './reaction-presets.js';
import { useMessageMenuMobile } from './use-message-menu-mobile.js';

function makeMessage(seq: number): ChatMessage {
  return {
    id: 'msg-1',
    conversationId: 'conv-1',
    seq,
    deletedAt: null,
    reactions: [],
  } as unknown as ChatMessage;
}

describe('useMessageMenuMobile (#1619)', () => {
  const origMatchMedia = window.matchMedia;

  beforeEach(() => {
    vi.clearAllMocks();
    window.matchMedia = vi.fn((query: string) => ({
      matches: query.includes('767.98px') || query.includes('coarse'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;
  });

  afterEach(() => {
    cleanup();
    window.matchMedia = origMatchMedia;
  });

  it('блокирует свайп-ответ и дабл-тап реакцию для летящего сообщения (seq=0) и разрешает для подтверждённого', () => {
    const onReply = vi.fn();
    function Probe({ seq }: { seq: number }) {
      const m = useMessageMenuMobile({
        message: makeMessage(seq),
        selectionActive: false,
        replyMode: 'quote',
        captureSelection: vi.fn(),
        onReply,
      });
      return (
        <div
          data-testid="probe-bubble"
          data-slot="bubble-content"
          data-can-swipe={String(m.canMobileSwipeReply)}
          onDoubleClick={m.handleDoubleClick}
        >
          <span data-slot="message-text">Текст</span>
        </div>
      );
    }

    const { rerender } = render(<Probe seq={0} />);
    const bubble = screen.getByTestId('probe-bubble');
    expect(bubble.dataset.canSwipe).toBe('false');
    fireEvent.doubleClick(bubble);
    expect(h.mutate).not.toHaveBeenCalled();

    rerender(<Probe seq={5} />);
    expect(bubble.dataset.canSwipe).toBe('true');
    fireEvent.doubleClick(bubble);
    expect(h.mutate).toHaveBeenCalledWith({
      messageId: 'msg-1',
      emoji: REACTION_BASE,
      remove: false,
    });
  });
});
