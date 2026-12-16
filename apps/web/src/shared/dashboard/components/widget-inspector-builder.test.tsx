// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ui,
  type BiBuilderQuery,
  type BiBuilderSchemaResponse,
  type DashboardWidget,
} from '@nodus/contracts';

import { WidgetInspectorBuilder } from './widget-inspector-builder.js';
import { WidgetInspectorKindSections } from './widget-inspector-sections.js';

beforeAll(() => {
  if (typeof Element !== 'undefined') {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.scrollIntoView = () => {};
  }
});

afterEach(() => {
  cleanup();
});

const REG_ID = '00000000-0000-4000-8000-0000000000r1';
const CH_ID = '00000000-0000-4000-8000-0000000000c1';
const SCHEMA: BiBuilderSchemaResponse = {
  entities: [
    {
      entity: 'tasks',
      label: 'Задачи',
      available: true,
      fields: [
        {
          key: 'status',
          label: 'Статус',
          valueKind: 'enum',
          groupable: true,
          aggregatable: false,
          filterable: true,
          group: 'system',
        },
        {
          key: 'planHours',
          label: 'План часов',
          valueKind: 'duration',
          groupable: false,
          aggregatable: true,
          filterable: true,
          group: 'system',
        },
        {
          key: 'dueDate',
          label: 'Срок',
          valueKind: 'date',
          groupable: true,
          aggregatable: false,
          filterable: true,
          group: 'system',
        },
      ],
    },
    { entity: 'registry_rows', label: 'Строки реестра', available: true, fields: [] },
  ],
  registries: [
    {
      id: REG_ID,
      name: 'Журнал замечаний',
      fields: [
        {
          key: 'cf.1',
          label: 'Раздел',
          valueKind: 'text',
          groupable: true,
          aggregatable: false,
          filterable: true,
          group: 'custom_field',
        },
      ],
    },
  ],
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

/** Тесты BI-конструктора (`WidgetInspectorBuilder`) и секций видов виджетов (`WidgetInspectorKindSections`). */
describe('WidgetInspectorBuilder & WidgetInspectorKindSections', () => {
  it('меняет сущность, выбирает реестр при registry_rows и настраивает группировку с датой', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <WidgetInspectorBuilder query={makeBaseQuery()} schema={SCHEMA} onChange={onChange} />,
    );

    fireEvent.click(screen.getByRole('combobox', { name: ui.reports.builder.entityLabel }));
    fireEvent.click(
      screen.getByRole('option', { name: ui.reports.builder.entities.registry_rows }),
    );
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        entity: 'registry_rows',
        registryId: REG_ID,
        measures: [{ fn: 'count' }],
        groupBy: undefined,
      }),
    );

    rerender(
      <WidgetInspectorBuilder
        query={makeBaseQuery({ entity: 'registry_rows', registryId: REG_ID })}
        schema={SCHEMA}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole('combobox', { name: ui.reports.builder.registryLabel })).toBeTruthy();

    rerender(
      <WidgetInspectorBuilder
        query={makeBaseQuery({ groupBy: { field: 'dueDate', dateBucket: 'month' } })}
        schema={SCHEMA}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole('combobox', { name: ui.reports.builder.groupByLabel }));
    fireEvent.click(screen.getByRole('option', { name: 'Статус' }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ groupBy: { field: 'status' } }),
    );
  });

  it('добавляет и удаляет меры, переключает агрегацию и выбирает колонки для table', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <WidgetInspectorBuilder
        query={makeBaseQuery({ columns: ['status'] })}
        schema={SCHEMA}
        showSeriesBy={false}
        showColumns
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.reports.builder.addMeasure }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ measures: [{ fn: 'count' }, { fn: 'count' }] }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'План часов' }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ columns: ['status', 'planHours'] }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Статус' }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ columns: [] }));

    rerender(
      <WidgetInspectorBuilder
        query={makeBaseQuery({ measures: [{ fn: 'sum' }, { fn: 'count' }] })}
        schema={SCHEMA}
        showSeriesBy={false}
        showColumns
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getAllByRole('button', { name: ui.reports.aria.removeMeasure })[1]!);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ measures: [{ fn: 'sum' }] }));
  });

  it('WidgetInspectorKindSections рендерит настройки для pivot, table, markdown, news_feed, banner и null для kpi', () => {
    const onChange = vi.fn();
    const layout = { x: 0, y: 0, w: 6, h: 4 };
    const pivotWidget: DashboardWidget = {
      id: 'w-1',
      kind: 'pivot',
      title: 'Сводная',
      layout,
      builderQuery: makeBaseQuery(),
      period: 'inherit',
      tone: 'chart-1',
      showTotals: true,
      heatmapCells: false,
    };

    const { rerender } = render(
      <WidgetInspectorKindSections
        widget={pivotWidget}
        builderSchema={SCHEMA}
        openChannels={[]}
        onChange={onChange}
      />,
    );
    const switches = screen.getAllByRole('switch');
    fireEvent.click(switches[0]!);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ showTotals: false }));
    fireEvent.click(switches[1]!);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ heatmapCells: true }));

    rerender(
      <WidgetInspectorKindSections
        widget={{
          id: 'w-2',
          kind: 'table',
          title: 'Таблица',
          layout,
          builderQuery: makeBaseQuery(),
          period: 'inherit',
          limit: 10,
        }}
        builderSchema={SCHEMA}
        openChannels={[]}
        onChange={onChange}
      />,
    );
    expect(screen.getByText(ui.reports.builder.columnsLabel)).toBeTruthy();

    rerender(
      <WidgetInspectorKindSections
        widget={{
          id: 'w-3',
          kind: 'markdown',
          title: 'Заметка',
          layout,
          variant: 'note',
          body: 'Старый текст',
        }}
        openChannels={[]}
        onChange={onChange}
      />,
    );
    fireEvent.change(screen.getByDisplayValue('Старый текст'), { target: { value: 'Новый' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ body: 'Новый' }));

    rerender(
      <WidgetInspectorKindSections
        widget={{
          id: 'w-4',
          kind: 'news_feed',
          title: 'Новости',
          layout,
          channelId: null,
          limit: 5,
        }}
        openChannels={[{ id: CH_ID, title: 'Объявления', memberCount: 10 }]}
        onChange={onChange}
      />,
    );
    fireEvent.click(
      screen.getByRole('combobox', { name: ui.home.dashboard.inspector.fieldChannel }),
    );
    fireEvent.click(screen.getByRole('option', { name: 'Объявления' }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ channelId: CH_ID }));

    rerender(
      <WidgetInspectorKindSections
        widget={{
          id: 'w-5',
          kind: 'banner',
          title: 'Баннер',
          layout,
          body: 'Объявление',
          tone: 'chart-2',
        }}
        openChannels={[]}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.tones['chart-3'] }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ tone: 'chart-3' }));

    const { container } = render(
      <WidgetInspectorKindSections
        widget={{
          id: 'w-6',
          kind: 'kpi',
          title: 'KPI',
          layout,
          source: 'tasks',
          metric: 'tasks_total',
          period: 'inherit',
          tone: 'chart-1',
          icon: 'tasks',
        }}
        openChannels={[]}
        onChange={onChange}
      />,
    );
    expect(container.innerHTML).toBe('');
  });

  it('изолирует задачные системные фильтры от projects/kb_articles и сохраняет дробный ввод 1.05 в числовом фильтре (#1616)', () => {
    const onChange = vi.fn();
    const projectSchema: BiBuilderSchemaResponse = {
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

    // Для сущности `projects` без cf.* кнопка «Добавить фильтр» не появляется (задачные typeId/status не подмешиваются).
    const { rerender } = render(
      <WidgetInspectorBuilder
        query={makeBaseQuery({ entity: 'projects' })}
        schema={projectSchema}
        onChange={onChange}
      />,
    );
    expect(screen.queryByRole('button', { name: ui.reports.builder.addFilter })).toBeNull();

    // Для числового поля cf.hours набор "1.0" не сбрасывается на "1", а "1.05" коммитится как 1.05; очистка даёт undefined.
    const numQuery = makeBaseQuery({
      entity: 'tasks',
      where: [{ kind: 'field', field: 'cf.hours', op: 'gt', value: 1 }],
    });
    rerender(
      <WidgetInspectorBuilder query={numQuery} schema={projectSchema} onChange={onChange} />,
    );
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
