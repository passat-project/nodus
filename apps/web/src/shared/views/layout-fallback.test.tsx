// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyListFilters, type FilterFieldDef } from './list-filters.js';
import { FilterCombobox } from './filter-combobox.js';
import { matchLetterText } from './letter-filter-matchers.js';
import { groupViewFields } from './view-settings.js';
import { splitKanbanViewFields } from './kanban-view-settings.js';

vi.mock('../lib/use-mobile.js', () => ({ useIsMobile: () => false }));

afterEach(cleanup);

describe('shared/views — автосмена раскладки клавиатуры (#1807)', () => {
  it('applyListFilters делает fallback только при 0 прямых совпадений', () => {
    const items = [
      { id: '1', name: 'Настройка доступа' },
      { id: '2', name: 'a.puzikov' },
      { id: '3', name: 'Nodus Portal' },
    ];
    const defs: FilterFieldDef<(typeof items)[number]>[] = [];

    expect(applyListFilters(items, defs, {}, 'фюзгя', (i) => i.name).map((i) => i.id)).toEqual([
      '2',
    ]);
    expect(applyListFilters(items, defs, {}, 'тщв', (i) => i.name).map((i) => i.id)).toEqual(['3']);
    expect(applyListFilters(items, defs, {}, 'yfcn', (i) => i.name).map((i) => i.id)).toEqual([
      '1',
    ]);
  });

  it('matchLetterText поддерживает раскладку для contains, не ломая not_contains', () => {
    expect(matchLetterText('Вх-2026/431 Смета', 'd[-2026')).toBe(true);
    expect(
      matchLetterText('Вх-2026/431 Смета', { __cond: true, op: 'contains', value: 'cvtn' }),
    ).toBe(true);
    expect(
      matchLetterText('Вх-2026/431 Смета', { __cond: true, op: 'not_contains', value: 'cvtn' }),
    ).toBe(true);
  });

  it('groupViewFields и splitKanbanViewFields находят поля и атрибуты при ошибочной раскладке', () => {
    const fields = [
      {
        id: 'title',
        label: 'Название',
        defaultVisible: true,
        visible: true,
        group: 'system' as const,
      },
      {
        id: 'cf.code',
        label: 'Шифр Nodus',
        defaultVisible: false,
        visible: false,
        group: 'attributes' as const,
      },
    ];
    expect(groupViewFields(fields, 'тщвгы')[0]?.fields.map((f) => f.id)).toEqual(['cf.code']);
    expect(splitKanbanViewFields(fields, 'ibah').filteredAttributes.map((f) => f.id)).toEqual([
      'cf.code',
    ]);
  });

  it('FilterCombobox находит варианты при ошибочной раскладке', () => {
    const onChange = vi.fn();
    render(
      <FilterCombobox
        ariaLabel="Стадия"
        value={undefined}
        onChange={onChange}
        options={[
          { value: '1', label: 'Согласование' },
          { value: '2', label: 'Nodus Core' },
        ]}
      />,
    );
    const input = screen.getByRole('textbox', { name: 'Стадия' });
    fireEvent.click(input);
    fireEvent.change(input, { target: { value: 'тщвгы' } });
    expect(screen.getByText('Nodus Core')).toBeTruthy();
    expect(screen.queryByText('Согласование')).toBeNull();
  });
});
