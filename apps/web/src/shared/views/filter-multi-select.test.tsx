// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { FilterMultiSelect } from './filter-multi-select.js';

const OPTIONS = [
  { value: 'a', label: 'Договор' },
  { value: 'b', label: 'Тема' },
  { value: 'c', label: 'Тендер' },
];

afterEach(cleanup);

describe('FilterMultiSelect (#1749)', () => {
  it('выбирает несколько опций, фильтрует поиском, сбрасывает и форматирует сводку', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <FilterMultiSelect
        options={OPTIONS}
        values={[]}
        onChange={onChange}
        ariaLabel="Тип проекта"
      />,
    );
    expect(screen.getByText(ui.filters.any)).toBeTruthy();

    const trigger = screen.getByRole('button', { name: 'Тип проекта' });
    fireEvent.click(trigger);
    expect(screen.getByRole('textbox', { name: 'Тип проекта' })).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Тип проекта' }), {
      target: { value: 'Те' },
    });
    expect(screen.queryByText('Договор')).toBeNull();
    expect(screen.getByText('Тема')).toBeTruthy();

    fireEvent.click(screen.getByRole('option', { name: 'Тема' }));
    expect(onChange).toHaveBeenLastCalledWith(['b']);

    rerender(
      <FilterMultiSelect
        options={OPTIONS}
        values={['a', 'b', 'c']}
        onChange={onChange}
        ariaLabel="Тип проекта"
      />,
    );
    expect(screen.getByText('Договор +2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: `${ui.filters.reset}: Тип проекта` }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('не открывается в disabled-режиме и работает с кнопками футера «Очистить»/«Готово»', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <FilterMultiSelect
        options={OPTIONS}
        values={['a', 'b']}
        onChange={onChange}
        ariaLabel="Тип"
        disabled
      />,
    );
    expect(screen.getByText('Договор, Тема')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Тип' }));
    expect(screen.queryByRole('listbox')).toBeNull();

    rerender(
      <FilterMultiSelect
        options={OPTIONS}
        values={['a', 'b']}
        onChange={onChange}
        ariaLabel="Тип"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Тип' }));
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.multiPicker.clearAll }));
    expect(onChange).toHaveBeenLastCalledWith([]);
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.multiPicker.done }));
  });
});
