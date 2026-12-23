// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NotificationSummary } from '@nodus/contracts';

let mockSummary: NotificationSummary | undefined = undefined;

vi.mock('../api/notifications-api.js', () => ({
  useNotificationSummary: () => ({ data: mockSummary }),
}));

import { NotificationsBellButton } from './bell-button.js';

afterEach(() => {
  cleanup();
  mockSummary = undefined;
});

describe('NotificationsBellButton — 4-уровневый счётчик колокольчика (#1511)', () => {
  it('urgent > 0 показывает молнию поверх остальных счётчиков', () => {
    mockSummary = { attention: 105, urgent: 2, high: 3, medium: 100, low: 10 };
    const { container } = render(<NotificationsBellButton />);
    expect(container.querySelector('[data-slot="urgent-unread-badge"]')).toBeTruthy();
  });

  it('high > 0 при 99 серых показывает только красное число важных (3)', () => {
    mockSummary = { attention: 102, urgent: 0, high: 3, medium: 99, low: 15 };
    render(<NotificationsBellButton />);
    const badge = screen.getByText('3').parentElement!;
    expect(badge.className).toContain('bg-danger');
  });

  it('только medium > 0 показывает серый счётчик без красного', () => {
    mockSummary = { attention: 7, urgent: 0, high: 0, medium: 7, low: 4 };
    render(<NotificationsBellButton />);
    const badge = screen.getByText('7').parentElement!;
    expect(badge.className).not.toContain('bg-danger');
  });

  it('только low > 0 показывает тихую точку без числа в углу кнопки, а не внутри иконки Bell', () => {
    mockSummary = { attention: 0, urgent: 0, high: 0, medium: 0, low: 5 };
    const { container } = render(<NotificationsBellButton />);
    const dot = container.querySelector('[data-slot="quiet-unread-dot"]');
    expect(dot).toBeTruthy();
    expect(dot?.className).toContain('top-0.5');
    expect(dot?.className).toContain('right-0.5');
    expect(screen.queryByText('5')).toBeNull();
  });
});
