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

  it('включает каскадное меню «Тип → Статусы» для сгруппированных опций (в т.ч. с внегрупповыми) и переключается на поиск (#1661)', () => {
    const onChange = vi.fn();
    const stageOptions = [
      { value: 's1', label: 'Стандартный · Ожидает', group: 'Стандартный', shortLabel: 'Ожидает' },
      {
        value: 's2',
        label: 'Стандартный · На утверждении',
        group: 'Стандартный',
        shortLabel: 'На утверждении',
      },
      { value: 's3', label: 'Быстрый · В работе', group: 'Быстрый', shortLabel: 'В работе' },
      { value: 's-arch', label: 'Архивная стадия' },
    ];
    render(
      <FilterMultiSelect
        options={stageOptions}
        values={[]}
        onChange={onChange}
        ariaLabel="Статус"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Статус' }));

    // Контейнер поповера не обрезает правый каскадный подпопап.
    const popover = document.querySelector('[data-slot="popover-content"]');
    expect(popover?.className).toContain('overflow-visible');

    // Слева только типы и архивная стадия; плоских «Тип · Статус» нет.
    expect(screen.getByRole('button', { name: /Стандартный/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Быстрый/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Архивная стадия' })).toBeTruthy();
    expect(screen.queryByText('Стандартный · Ожидает')).toBeNull();
    expect(screen.queryByRole('option', { name: 'На утверждении' })).toBeNull();

    // Наведение на тип открывает правый подпопап со статусами и чекбоксами без вложенных listbox.
    fireEvent.mouseEnter(screen.getByRole('button', { name: /Стандартный/ }));
    expect(screen.getByRole('listbox', { name: 'Стандартный' })).toBeTruthy();
    expect(document.querySelector('[role="listbox"] [role="listbox"]')).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: 'На утверждении' }));
    expect(onChange).toHaveBeenLastCalledWith(['s2']);

    // Ввод текста в поиск переключает меню на плоский умный поиск по всем статусам.
    fireEvent.change(screen.getByRole('textbox', { name: 'Статус' }), {
      target: { value: 'Быстрый' },
    });
    expect(screen.getByRole('option', { name: 'Быстрый · В работе' })).toBeTruthy();
    expect(screen.queryByText('Стандартный · Ожидает')).toBeNull();
  });

  it('стрелки ArrowDown/ArrowUp в каскаде с внегрупповыми опциями держат фокус внутри открытого подпопапа (#1661)', () => {
    const onChange = vi.fn();
    const stageOptions = [
      { value: 's1', label: 'Стандартный · Ожидает', group: 'Стандартный', shortLabel: 'Ожидает' },
      {
        value: 's2',
        label: 'Стандартный · В работе',
        group: 'Стандартный',
        shortLabel: 'В работе',
      },
      { value: 's3', label: 'Быстрый · Ожидает', group: 'Быстрый', shortLabel: 'Ожидает' },
      { value: 's-arch', label: 'Архивная стадия' },
    ];
    render(
      <FilterMultiSelect
        options={stageOptions}
        values={['s1']}
        onChange={onChange}
        ariaLabel="Статус"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Статус' }));
    const search = screen.getByRole('textbox', { name: 'Статус' });
    // Из поиска ArrowDown попадает на первую опцию открытого подпопапа «Стандартный», а не на внегрупповую опцию.
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toContain('Ожидает');
    // ArrowUp с первой опции не уводит фокус во внегрупповую секцию и не схлопывает подпопап.
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowUp' });
    expect(screen.getByRole('listbox', { name: 'Стандартный' })).toBeTruthy();
  });
});
