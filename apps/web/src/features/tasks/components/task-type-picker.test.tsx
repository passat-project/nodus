// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { TaskTypePicker } from './task-type-picker.js';

/** Селект типа задач «Все типы ▾» слева от поиска (#438). */

const mockTypes = [
  {
    id: 'type-std',
    code: 'task',
    name: 'Стандартный',
    icon: 'square-check',
    color: 'info',
  },
  {
    id: 'type-overtime',
    code: 'overtime',
    name: 'Переработка',
    icon: 'calendar-clock',
    color: 'warning',
  },
];

vi.mock('../../../shared/api/process-types-api.js', () => ({
  useAliveProcessTypes: () => ({ data: mockTypes }),
}));

afterEach(cleanup);

describe('TaskTypePicker (#438)', () => {
  it('показывает «Все типы» по умолчанию, выбирает тип и сбрасывает обратно', () => {
    const onChange = vi.fn();
    const { rerender } = render(<TaskTypePicker value={undefined} onChange={onChange} />);

    const trigger = screen.getByRole('button', {
      name: `${ui.tasks.type}: ${ui.tasks.allTypes}`,
    });
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole('option', { name: 'Переработка' }));
    expect(onChange).toHaveBeenCalledWith('type-overtime');

    rerender(<TaskTypePicker value="type-overtime" onChange={onChange} />);
    const selectedTrigger = screen.getByRole('button', {
      name: `${ui.tasks.type}: Переработка`,
    });
    fireEvent.click(selectedTrigger);
    fireEvent.click(screen.getByRole('option', { name: ui.tasks.allTypes }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });
});
