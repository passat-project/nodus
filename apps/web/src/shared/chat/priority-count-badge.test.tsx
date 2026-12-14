// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { PriorityCountBadge } from './priority-count-badge.js';

describe('PriorityCountBadge (#456, В1)', () => {
  it('не рендерит ничего при нуле во всех бакетах', () => {
    const { container } = render(
      <PriorityCountBadge unread={{ urgent: 0, important: 0, normal: 0, quiet: 0 }} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('показывает чистую залитую молнию фирменного цвета без квадратика и цифр при наличии срочных', () => {
    const { container } = render(
      <PriorityCountBadge unread={{ urgent: 2, important: 5, normal: 100, quiet: 3 }} />,
    );
    const badge = container.querySelector('[data-slot="urgent-unread-badge"]');
    expect(badge).not.toBeNull();
    expect(badge?.className).toContain('text-primary');
    expect(badge?.className).not.toContain('bg-');
    expect(screen.queryByText('2')).toBeNull();
    expect(screen.queryByText('5')).toBeNull();
  });

  it('показывает строго число важных красным при 0 срочных и наличии important + normal', () => {
    render(<PriorityCountBadge unread={{ urgent: 0, important: 1, normal: 100, quiet: 5 }} />);
    const badge = screen.getByText('1').closest('[data-slot="count-badge"]');
    expect(badge).not.toBeNull();
    expect(badge?.className).toContain('bg-danger');
  });

  it('показывает серый счётчик обычных при 0 срочных и 0 важных', () => {
    render(<PriorityCountBadge unread={{ urgent: 0, important: 0, normal: 7, quiet: 3 }} />);
    const badge = screen.getByText('7').closest('[data-slot="count-badge"]');
    expect(badge).not.toBeNull();
    expect(badge?.className).toContain('bg-badge-muted');
  });

  it('показывает тихую точку при 0 срочных, важных и обычных', () => {
    const { container } = render(
      <PriorityCountBadge unread={{ urgent: 0, important: 0, normal: 0, quiet: 4 }} />,
    );
    const dot = container.querySelector('[data-slot="quiet-unread-dot"]');
    expect(dot).not.toBeNull();
    expect(screen.queryByText('4')).toBeNull();
  });
});
