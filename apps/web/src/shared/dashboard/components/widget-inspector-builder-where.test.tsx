// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ui, type BiBuilderFieldMeta, type BiBuilderQuery } from '@nodus/contracts';

import { BuilderWhereSection } from './widget-inspector-builder-where.js';

beforeAll(() => {
  if (typeof Element !== 'undefined') {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.scrollIntoView = () => {};
  }
});

afterEach(() => {
  cleanup();
});

const CF_KEY = 'cf.00000000-0000-4000-8000-000000000001' as const;
const IND_KEY = 'ind.00000000-0000-4000-8000-000000000002' as const;

const FIELDS: BiBuilderFieldMeta[] = [
  {
    key: CF_KEY,
    label: 'Шифр',
    valueKind: 'text',
    groupable: true,
    aggregatable: false,
    filterable: true,
    group: 'custom_field',
  },
  {
    key: IND_KEY,
    label: 'Выдано',
    valueKind: 'number',
    groupable: false,
    aggregatable: true,
    filterable: true,
    group: 'indicator',
  },
];

/** Тесты секции фильтров `BuilderWhereSection` BI-конструктора (#1466). */
describe('BuilderWhereSection (#1466)', () => {
  it('добавляет фильтр, меняет поле/оператор/значение и удаляет условие', () => {
    const onChangeWhere = vi.fn();
    const { rerender } = render(
      <BuilderWhereSection fields={FIELDS} where={[]} onChangeWhere={onChangeWhere} />,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.reports.builder.addFilter }));
    expect(onChangeWhere).toHaveBeenCalledWith([{ kind: 'field', field: CF_KEY, op: 'filled' }]);

    const activeWhere: BiBuilderQuery['where'] = [
      { kind: 'field', field: CF_KEY, op: 'eq', value: 'АР' },
    ];
    rerender(
      <BuilderWhereSection fields={FIELDS} where={activeWhere} onChangeWhere={onChangeWhere} />,
    );

    const input = screen.getByPlaceholderText(ui.reports.labels.filterValuePlaceholder);
    fireEvent.change(input, { target: { value: 'КЖ' } });
    expect(onChangeWhere).toHaveBeenLastCalledWith([
      { kind: 'field', field: CF_KEY, op: 'eq', value: 'КЖ' },
    ]);

    const combos = screen.getAllByRole('combobox');
    fireEvent.click(combos[0]!);
    fireEvent.click(screen.getByRole('option', { name: 'Выдано' }));
    expect(onChangeWhere).toHaveBeenLastCalledWith([
      { kind: 'field', field: IND_KEY, op: 'eq', value: 'АР' },
    ]);

    fireEvent.click(combos[1]!);
    fireEvent.click(screen.getByRole('option', { name: ui.reports.labels.filterOpNotFilled }));
    expect(onChangeWhere).toHaveBeenLastCalledWith([
      { kind: 'field', field: CF_KEY, op: 'not_filled', value: undefined },
    ]);

    fireEvent.click(screen.getByRole('button', { name: ui.reports.aria.removeRule }));
    expect(onChangeWhere).toHaveBeenLastCalledWith([]);
  });
});
