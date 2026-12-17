// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/use-mobile.js', () => ({ useIsMobile: () => false }));

import { FilterCombobox } from './filter-combobox.js';
import type { FilterOption } from './list-filters.js';

afterEach(cleanup);

/** Смешанные стадии как из `GET /tasks/stages` на живых данных: два типа + архивная без группы (#1661). */
const MIXED_STAGE_OPTIONS: FilterOption[] = [
  { value: 's1', label: 'Стандартный · Ожидает', group: 'Стандартный', shortLabel: 'Ожидает' },
  { value: 's2', label: 'Стандартный · В работе', group: 'Стандартный', shortLabel: 'В работе' },
  { value: 's3', label: 'Быстрый · Ожидает', group: 'Быстрый', shortLabel: 'Ожидает' },
  { value: 's-extra', label: 'Архивная стадия' },
];

describe('FilterCombobox: каскад и ширина поповера (#1319, #1661)', () => {
  it('включает каскадный выбор типов и статусов даже при наличии внегрупповых опций и использует ширину триггера Radix', () => {
    const onChange = vi.fn();
    render(
      <FilterCombobox
        options={MIXED_STAGE_OPTIONS}
        value={undefined}
        onChange={onChange}
        ariaLabel="Статус"
      />,
    );

    const input = screen.getByRole('textbox', { name: 'Статус' });
    fireEvent.click(input);

    const panel = document.querySelector('[data-slot="popover-content"]');
    expect(panel?.className).toContain('w-(--radix-popover-trigger-width)');
    expect(panel?.className).not.toContain('w-(--radix-popover-anchor-width)');

    // Каскад включён: слева только типы и архивная стадия, статусы маршрутов скрыты до наведения.
    expect(screen.getByText('Стандартный')).toBeDefined();
    expect(screen.getByText('Быстрый')).toBeDefined();
    expect(screen.getByText('Архивная стадия')).toBeDefined();
    expect(screen.queryByText('Стандартный · Ожидает')).toBeNull();
    expect(screen.queryByText('В работе')).toBeNull();

    // Наведение на тип раскрывает правый подпопап со статусами только этого типа.
    fireEvent.mouseEnter(screen.getByText('Стандартный'));
    expect(screen.getByText('В работе')).toBeDefined();

    fireEvent.click(screen.getByText('В работе'));
    expect(onChange).toHaveBeenCalledWith('s2');
  });

  it('при вводе поискового запроса переключается на фильтрацию плоских подписей', () => {
    const onChange = vi.fn();
    render(
      <FilterCombobox
        options={MIXED_STAGE_OPTIONS}
        value={undefined}
        onChange={onChange}
        ariaLabel="Статус"
      />,
    );

    const input = screen.getByRole('textbox', { name: 'Статус' });
    fireEvent.change(input, { target: { value: 'Быстрый' } });

    expect(screen.getByText('Быстрый · Ожидает')).toBeDefined();
    expect(screen.queryByText('Стандартный · Ожидает')).toBeNull();
  });
});
