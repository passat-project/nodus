// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type BiBuilderQuery, type BiBuilderSchemaResponse } from '@nodus/contracts';

import { WidgetInspectorBuilder } from './widget-inspector-builder.js';

afterEach(cleanup);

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
