// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldRef } from '@nodus/contracts';

const bridge = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('../lib/card-bridge.js', () => ({
  openCardViaBridge: bridge.open,
}));

import { MultiRefChips } from './multi-ref-chips.js';

afterEach(() => {
  cleanup();
  bridge.open.mockReset();
});

describe('MultiRefChips: маппинг user → employee для openCardViaBridge (#1748)', () => {
  const userRefs = new Map<string, CustomFieldRef>([
    ['u-1', { kind: 'user', id: 'u-1', name: 'Иван Петров', avatarUrl: null, archived: false }],
    ['u-2', { kind: 'user', id: 'u-2', name: 'Анна Сидорова', avatarUrl: null, archived: false }],
  ]);

  it('клик по первому сотруднику и по сотруднику в overflow-поповере передаёт kind="employee"', () => {
    render(
      <MultiRefChips
        type="user"
        label="Согласующие"
        ids={['u-1', 'u-2']}
        refs={userRefs}
        interactive
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Иван Петров/ }));
    expect(bridge.open).toHaveBeenCalledWith({ kind: 'employee', id: 'u-1' });

    fireEvent.click(screen.getByLabelText('+1'));
    fireEvent.click(screen.getByRole('button', { name: /Анна Сидорова/ }));
    expect(bridge.open).toHaveBeenCalledWith({ kind: 'employee', id: 'u-2' });
  });
});
