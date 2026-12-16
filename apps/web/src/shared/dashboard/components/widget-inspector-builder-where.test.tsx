// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ui,
  type BiBuilderFieldMeta,
  type BiBuilderQuery,
  type BiBuilderSchemaResponse,
} from '@nodus/contracts';

import { WidgetInspectorBuilder } from './widget-inspector-builder.js';
import { BuilderWhereSection } from './widget-inspector-builder-where.js';

beforeAll(() => {
  if (typeof Element !== 'undefined') {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.scrollIntoView = () => {};
  }
});

afterEach(cleanup);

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

const SCHEMA: BiBuilderSchemaResponse = {
  entities: [
    {
      entity: 'projects',
      label: 'Проекты',
      available: true,
      fields: [
        {
          key: 'typeId',
          label: 'Тип проекта',
          valueKind: 'enum',
          groupable: true,
          aggregatable: false,
          filterable: true,
          group: 'system',
        },
        {
          key: 'status',
          label: 'Статус проекта',
          valueKind: 'enum',
          groupable: true,
          aggregatable: false,
          filterable: true,
          group: 'system',
        },
      ],
    },
    {
      entity: 'tasks',
      label: 'Задачи',
      available: true,
      fields: [
        {
          key: 'cf.hours',
          label: 'Часы',
          valueKind: 'number',
          groupable: false,
          aggregatable: true,
          filterable: true,
          group: 'custom_field',
        },
      ],
    },
  ],
  registries: [],
};

function makeBaseQuery(overrides: Partial<BiBuilderQuery> = {}): BiBuilderQuery {
  return {
    entity: 'tasks',
    measures: [{ fn: 'count' }],
    where: [],
    sortBy: 'value_desc',
    limit: 12,
    ...overrides,
  };
}

/** Тесты секции фильтров `BuilderWhereSection` BI-конструктора (#1466). */
describe('BuilderWhereSection (#1466)', () => {
  it('добавляет фильтр, меняет поле (сбрасывая нечисловое значение для number)/оператор/значение и удаляет условие', () => {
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

    // Переключение со строкового поля ('АР') на числовое (IND_KEY) сбрасывает нечисловое value в undefined (#1616).
    const combos = screen.getAllByRole('combobox');
    fireEvent.click(combos[0]!);
    fireEvent.click(screen.getByRole('option', { name: 'Выдано' }));
    expect(onChangeWhere).toHaveBeenLastCalledWith([
      { kind: 'field', field: IND_KEY, op: 'eq', value: undefined },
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

/** Тесты секции `where` BI-конструктора: изоляция по `entity` и ввод дробных чисел (#1616). */
describe('BuilderWhereSection (#1616)', () => {
  it('изолирует задачные системные фильтры от projects/kb_articles и сохраняет дробный ввод 1.05', () => {
    const onChange = vi.fn();

    // Для сущности `projects` без cf.* кнопка «Добавить фильтр» не появляется (задачные typeId/status не подмешиваются).
    const { rerender } = render(
      <WidgetInspectorBuilder
        query={makeBaseQuery({ entity: 'projects' })}
        schema={SCHEMA}
        onChange={onChange}
      />,
    );
    expect(screen.queryByRole('button', { name: ui.reports.builder.addFilter })).toBeNull();

    // Для числового поля cf.hours набор "1.0" не сбрасывается на "1", а "1.05" коммитится как 1.05; очистка даёт undefined.
    const numQuery = makeBaseQuery({
      entity: 'tasks',
      where: [{ kind: 'field', field: 'cf.hours', op: 'gt', value: 1 }],
    });
    rerender(<WidgetInspectorBuilder query={numQuery} schema={SCHEMA} onChange={onChange} />);
    const numInput = screen.getByPlaceholderText(
      ui.reports.labels.filterValuePlaceholder,
    ) as HTMLInputElement;
    expect(numInput.step).toBe('any');

    fireEvent.change(numInput, { target: { value: '1.0' } });
    expect(numInput.value).toBe('1.0');
    fireEvent.change(numInput, { target: { value: '1.05' } });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: [{ kind: 'field', field: 'cf.hours', op: 'gt', value: 1.05 }],
      }),
    );

    fireEvent.change(numInput, { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: [{ kind: 'field', field: 'cf.hours', op: 'gt', value: undefined }],
      }),
    );
  });
});
