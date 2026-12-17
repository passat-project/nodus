// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FilterCascadeMenu, groupFilterOptions } from './filter-cascade-menu.js';
import type { FilterOption } from './list-filters.js';

const stageOptions: FilterOption[] = [
  { value: 's1', label: 'Базовая · Новая', group: 'Базовая', shortLabel: 'Новая' },
  { value: 's2', label: 'Базовая · В работе', group: 'Базовая', shortLabel: 'В работе' },
  { value: 's3', label: 'Согласование · Проверка', group: 'Согласование', shortLabel: 'Проверка' },
];

afterEach(() => cleanup());

describe('FilterCascadeMenu (#1319)', () => {
  it('показывает слева типы, а при наведении/клике справа открывает статусы только этого типа', () => {
    const onSelect = vi.fn();
    render(
      <FilterCascadeMenu
        groups={groupFilterOptions(stageOptions)}
        value={undefined}
        onSelect={onSelect}
      />,
    );

    expect(screen.getByText('Базовая')).toBeDefined();
    expect(screen.getByText('Согласование')).toBeDefined();
    expect(screen.queryByText('Проверка')).toBeNull();

    fireEvent.mouseEnter(screen.getByText('Согласование'));
    expect(screen.getByText('Проверка')).toBeDefined();
    expect(screen.queryByText('Новая')).toBeNull();

    fireEvent.click(screen.getByText('Проверка'));
    expect(onSelect).toHaveBeenCalledWith('s3');
  });

  it('рендерит опции без группы внизу без пустой кнопки-стрелочки и скрывает подпопап при наведении на них', () => {
    const onSelect = vi.fn();
    const mixed: FilterOption[] = [...stageOptions, { value: 's-arch', label: 'Архивный этап' }];
    render(<FilterCascadeMenu groups={groupFilterOptions(mixed)} value="s3" onSelect={onSelect} />);

    expect(screen.getByText('Базовая')).toBeDefined();
    expect(screen.getByText('Согласование')).toBeDefined();
    expect(screen.getByText('Архивный этап')).toBeDefined();
    // Подпопап выбранной группы «Согласование» изначально открыт.
    expect(screen.getByText('Проверка')).toBeDefined();

    // Наведение на внегрупповую опцию закрывает правый подпопап, клик выбирает её.
    fireEvent.mouseEnter(screen.getByText('Архивный этап'));
    expect(screen.queryByText('Проверка')).toBeNull();

    fireEvent.click(screen.getByText('Архивный этап'));
    expect(onSelect).toHaveBeenCalledWith('s-arch');
  });
});
