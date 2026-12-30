// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { UnreadReactionBadge } from './unread-reaction-badge.js';

afterEach(cleanup);

describe('UnreadReactionBadge (#1845)', () => {
  it('не рендерится при нулевом или отрицательном счётчике', () => {
    const { container } = render(<UnreadReactionBadge count={0} />);
    expect(container.firstChild).toBeNull();
  });

  it('рендерит красное сердечко в списке чатов и приглушает в беззвучном чате', () => {
    const { rerender } = render(<UnreadReactionBadge count={3} variant="list" />);
    const el = screen.getByLabelText(/реакци/i);
    expect(el.getAttribute('data-slot')).toBe('unread-reaction-badge');
    expect(el.className).toContain('text-danger');

    rerender(<UnreadReactionBadge count={1} variant="list" muted />);
    expect(el.className).toContain('text-muted-foreground');
  });

  it('поддерживает варианты rail (кружок на аватарке) и thread (полоса обсуждения)', () => {
    const { rerender } = render(<UnreadReactionBadge count={2} variant="rail" />);
    const rail = screen.getByLabelText(/реакци/i);
    expect(rail.getAttribute('data-slot')).toBe('unread-reaction-badge');
    expect(rail.className).toContain('bg-danger');

    rerender(<UnreadReactionBadge count={2} variant="thread" onFilled />);
    const thread = screen.getByLabelText(/реакци/i);
    expect(thread.getAttribute('data-slot')).toBe('thread-unread-reaction-badge');
    expect(thread.className).toContain('text-danger');
  });
});
