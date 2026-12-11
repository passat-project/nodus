// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { LettersCounterToggles } from './letters-counter-toggles.js';

const countersMock = vi.fn();
vi.mock('../../../shared/api/letters-counters.js', () => ({
  useLetterCounters: () => ({ data: countersMock() }),
}));

describe('LettersCounterToggles (#1416)', () => {
  it('не рендерится на вкладке «Новые»', () => {
    countersMock.mockReturnValue({
      incomingActionRequired: 3,
      outgoingActionRequired: 1,
      overdue: 2,
      incomingBuckets: { urgent: 0, important: 1, normal: 2, quiet: 0 },
      outgoingBuckets: { urgent: 0, important: 0, normal: 1, quiet: 0 },
    });
    const { container } = render(
      <LettersCounterToggles box="new" filters={{}} onSetPreset={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('во входящих переключает action_required и overdue взаимоисключительно', () => {
    const onSetPreset = vi.fn();
    countersMock.mockReturnValue({
      incomingActionRequired: 3,
      outgoingActionRequired: 0,
      overdue: 2,
      incomingBuckets: { urgent: 0, important: 1, normal: 2, quiet: 0 },
      outgoingBuckets: { urgent: 0, important: 0, normal: 0, quiet: 0 },
    });
    render(<LettersCounterToggles box="incoming" filters={{}} onSetPreset={onSetPreset} />);
    fireEvent.click(screen.getByRole('button', { name: /Требует внимания/ }));
    expect(onSetPreset).toHaveBeenCalledWith('action_required');
    fireEvent.click(screen.getByRole('button', { name: /Просрочено/ }));
    expect(onSetPreset).toHaveBeenCalledWith('overdue');
  });
});
