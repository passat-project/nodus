// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FilterCascadeMenu, groupFilterOptions, hasCascadeGroups } from './filter-cascade-menu.js';
import type { FilterOption } from './list-filters.js';

const stageOptions: FilterOption[] = [
  { value: 's1', label: 'Базовая · Новая', group: 'Базовая', shortLabel: 'Новая' },
  { value: 's2', label: 'Базовая · В работе', group: 'Базовая', shortLabel: 'В работе' },
  { value: 's3', label: 'Согласование · Проверка', group: 'Согласование', shortLabel: 'Проверка' },
];

afterEach(() => cleanup());

describe('FilterCascadeMenu (#1319, #1661)', () => {
  it('hasCascadeGroups включает каскад при ≥ 2 именованных группах и игнорирует внегрупповые опции', () => {
    expect(hasCascadeGroups(groupFilterOptions(stageOptions))).toBe(true);
    expect(
      hasCascadeGroups(groupFilterOptions([...stageOptions, { value: 'arch', label: 'Архив' }])),
    ).toBe(true);
    expect(hasCascadeGroups(groupFilterOptions(stageOptions.slice(0, 2)))).toBe(false);
    expect(
      hasCascadeGroups(
        groupFilterOptions([...stageOptions.slice(0, 2), { value: 'arch', label: 'Архив' }]),
      ),
    ).toBe(false);
  });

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

  it('в режиме multiple показывает чекбоксы, счётчик выбранных у типа и позволяет отмечать статусы из разных групп', () => {
    const onToggle = vi.fn();
    const mixed: FilterOption[] = [...stageOptions, { value: 's-arch', label: 'Архивный этап' }];
    render(
      <FilterCascadeMenu
        multiple
        groups={groupFilterOptions(mixed)}
        values={['s1', 's2', 's-arch']}
        onToggle={onToggle}
      />,
    );

    // У группы «Базовая» выбрано 2 статуса — отображается счётчик 2 и открыт её подпопап.
    const baseButton = screen.getByRole('button', { name: /Базовая/ });
    expect(baseButton.textContent).toContain('2');
    const listbox = screen.getByRole('listbox', { name: 'Базовая' });
    expect(listbox.getAttribute('aria-multiselectable')).toBe('true');

    const inProgress = screen.getByRole('option', { name: 'В работе' });
    expect(inProgress.getAttribute('aria-selected')).toBe('true');
    fireEvent.click(inProgress);
    expect(onToggle).toHaveBeenLastCalledWith('s2');

    // Переход на второй тип позволяет отметить статус из него.
    fireEvent.mouseEnter(screen.getByRole('button', { name: /Согласование/ }));
    const review = screen.getByRole('option', { name: 'Проверка' });
    expect(review.getAttribute('aria-selected')).toBe('false');
    fireEvent.click(review);
    expect(onToggle).toHaveBeenLastCalledWith('s3');

    // Внегрупповая опция внизу обёрнута в собственный listbox и работает как чекбокс-опция.
    const archived = screen.getByRole('option', { name: 'Архивный этап' });
    expect(archived.closest('[role="listbox"]')).toBeTruthy();
    expect(archived.getAttribute('aria-selected')).toBe('true');
    fireEvent.click(archived);
    expect(onToggle).toHaveBeenLastCalledWith('s-arch');
  });

  it('снятие последнего выбранного чекбокса в автоматически открытом подпопапе не схлопывает подпопап', () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <FilterCascadeMenu
        multiple
        groups={groupFilterOptions(stageOptions)}
        values={['s3']}
        onToggle={onToggle}
      />,
    );

    // Подпопап группы «Согласование» раскрыт автоматически при открытии.
    const review = screen.getByRole('option', { name: 'Проверка' });
    fireEvent.click(review);
    expect(onToggle).toHaveBeenCalledWith('s3');

    // После обновления values на [] подпопап остаётся открытым (группа закреплена).
    rerender(
      <FilterCascadeMenu
        multiple
        groups={groupFilterOptions(stageOptions)}
        values={[]}
        onToggle={onToggle}
      />,
    );
    expect(screen.getByRole('listbox', { name: 'Согласование' })).toBeDefined();
    expect(screen.getByRole('option', { name: 'Проверка' })).toBeDefined();
  });
});
