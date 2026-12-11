// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { JournalCounterToggles } from './journal-counter-toggles.js';

describe('JournalCounterToggles (#1416)', () => {
  it('не рендерит ничего, когда оба счётчика равны 0 и фильтры выключены', () => {
    const { container } = render(
      <JournalCounterToggles
        attention={{
          count: 0,
          active: false,
          label: 'Требует внимания',
          tone: 'muted',
          onToggle: vi.fn(),
        }}
        overdue={{
          count: 0,
          active: false,
          label: 'Просрочено',
          tone: 'danger',
          onToggle: vi.fn(),
        }}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('показывает кнопки с ненулевыми счётчиками и вызывает обработчики переключения', () => {
    const onAttention = vi.fn();
    const onOverdue = vi.fn();
    render(
      <JournalCounterToggles
        attention={{
          count: 4,
          active: false,
          label: 'Требует внимания',
          tone: 'muted',
          onToggle: onAttention,
        }}
        overdue={{
          count: 2,
          active: true,
          label: 'Просрочено',
          tone: 'danger',
          onToggle: onOverdue,
        }}
      />,
    );
    const attentionBtn = screen.getByRole('button', { name: /Требует внимания/ });
    const overdueBtn = screen.getByRole('button', { name: /Просрочено/ });
    expect(attentionBtn.getAttribute('aria-pressed')).toBe('false');
    expect(overdueBtn.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(attentionBtn);
    fireEvent.click(overdueBtn);
    expect(onAttention).toHaveBeenCalledTimes(1);
    expect(onOverdue).toHaveBeenCalledTimes(1);
  });
});
