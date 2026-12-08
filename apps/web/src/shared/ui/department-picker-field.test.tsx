// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DepartmentPickerField } from './department-picker-field.js';

vi.mock('../api/departments-list.js', () => ({
  useDepartmentsList: () => [
    { id: 'd1', name: 'Архитектурный отдел', depth: 0, isActive: true },
    { id: 'd2', name: 'Конструкторский отдел', depth: 1, isActive: true },
    { id: 'd3', name: 'Архивный отдел', depth: 0, isActive: false },
  ],
}));

describe('DepartmentPickerField (#38)', () => {
  afterEach(() => cleanup());

  it('показывает плейсхолдер, ищет среди активных подразделений и выбирает отдел', () => {
    const onChange = vi.fn();
    render(
      <DepartmentPickerField
        value={null}
        placeholder="Выберите подразделение"
        ariaLabel="Подразделение"
        onChange={onChange}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Подразделение' });
    expect(trigger.textContent).toContain('Выберите подразделение');
    fireEvent.click(trigger);

    expect(screen.getByText('Архитектурный отдел')).toBeTruthy();
    expect(screen.getByText('Конструкторский отдел')).toBeTruthy();
    expect(screen.queryByText('Архивный отдел')).toBeNull();

    const search = screen.getByRole('textbox');
    fireEvent.change(search, { target: { value: 'Констр' } });
    expect(screen.queryByText('Архитектурный отдел')).toBeNull();
    fireEvent.click(screen.getByText('Конструкторский отдел'));

    expect(onChange).toHaveBeenCalledWith('d2');
  });

  it('в disabled-режиме рендерит выбранное подразделение без поповера', () => {
    render(
      <DepartmentPickerField
        value="d1"
        placeholder="Выберите подразделение"
        ariaLabel="Подразделение"
        disabled
        onChange={vi.fn()}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Подразделение' }) as HTMLButtonElement;
    expect(trigger.disabled).toBe(true);
    expect(trigger.textContent).toContain('Архитектурный отдел');
  });
});
