// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { PriorityCountBadge } from './priority-count-badge.js';

describe('PriorityCountBadge (#456, В1)', () => {
  it('не рендерит ничего при нуле во всех бакетах', () => {
    const { container } = render(
      <PriorityCountBadge unread={{ important: 0, normal: 0, quiet: 0 }} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('показывает строго число важных красным при наличии important + normal (исключает 99+ красный)', () => {
    render(<PriorityCountBadge unread={{ important: 1, normal: 100, quiet: 5 }} />);
    const badge = screen.getByText('1').closest('[data-slot="count-badge"]');
    expect(badge).not.toBeNull();
    expect(badge?.className).toContain('bg-danger');
  });

  it('показывает серый счётчик обычных при 0 важных', () => {
    render(<PriorityCountBadge unread={{ important: 0, normal: 7, quiet: 3 }} />);
    const badge = screen.getByText('7').closest('[data-slot="count-badge"]');
    expect(badge).not.toBeNull();
    expect(badge?.className).toContain('bg-muted');
  });

  it('показывает тихую точку при 0 важных и 0 обычных', () => {
    const { container } = render(
      <PriorityCountBadge unread={{ important: 0, normal: 0, quiet: 4 }} />,
    );
    const dot = container.querySelector('[data-slot="quiet-unread-dot"]');
    expect(dot).not.toBeNull();
    expect(screen.queryByText('4')).toBeNull();
  });
});
