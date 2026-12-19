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
  it('показывает «Все типы» по умолчанию, счётчики по типам, выбирает тип и сбрасывает обратно', () => {
    const onChange = vi.fn();
    const countsByType = { 'type-std': 5, 'type-overtime': 2 };
    const { rerender, container } = render(
      <TaskTypePicker
        value={undefined}
        totalCount={7}
        countsByType={countsByType}
        onChange={onChange}
      />,
    );

    const trigger = screen.getByRole('button', {
      name: `${ui.tasks.type}: ${ui.tasks.allTypes}`,
    });
    fireEvent.click(trigger);

    expect(document.querySelector('[data-type-count="all"]')?.textContent).toBe('7');
    expect(document.querySelector('[data-type-count="type-std"]')?.textContent).toBe('5');
    expect(document.querySelector('[data-type-count="type-overtime"]')?.textContent).toBe('2');

    fireEvent.click(screen.getByRole('option', { name: /Переработка/ }));
    expect(onChange).toHaveBeenCalledWith('type-overtime');

    rerender(
      <TaskTypePicker
        value="type-overtime"
        totalCount={7}
        countsByType={countsByType}
        onChange={onChange}
      />,
    );
    const selectedTrigger = screen.getByRole('button', {
      name: `${ui.tasks.type}: Переработка`,
    });
    fireEvent.click(selectedTrigger);
    fireEvent.click(screen.getByRole('option', { name: new RegExp(ui.tasks.allTypes) }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    expect(container).toBeTruthy();
  });

  it('скрывает типы с 0 задач, но оставляет текущий выбранный тип (#1689)', () => {
    const onChange = vi.fn();
    const countsByType = { 'type-std': 5, 'type-overtime': 0 };
    const { rerender } = render(
      <TaskTypePicker
        value={undefined}
        totalCount={5}
        countsByType={countsByType}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: `${ui.tasks.type}: ${ui.tasks.allTypes}` }));
    expect(document.querySelector('[data-type-count="type-std"]')?.textContent).toBe('5');
    expect(document.querySelector('[data-type-count="type-overtime"]')).toBeNull();

    // Если пользователь уже находится внутри типа, где закрыли последнюю задачу, он остаётся в списке.
    rerender(
      <TaskTypePicker
        value="type-overtime"
        totalCount={5}
        countsByType={countsByType}
        onChange={onChange}
      />,
    );
    expect(document.querySelector('[data-type-count="type-overtime"]')?.textContent).toBe('0');
  });

  it('показывает все типы, пока счётчики ещё не загружены (#1689)', () => {
    render(
      <TaskTypePicker
        value={undefined}
        totalCount={undefined}
        countsByType={undefined}
        onChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: `${ui.tasks.type}: ${ui.tasks.allTypes}` }));
    expect(screen.getByRole('option', { name: /Стандартный/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /Переработка/ })).toBeTruthy();
  });
});
