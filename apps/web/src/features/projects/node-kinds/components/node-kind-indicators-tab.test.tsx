// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type FolderIndicatorDef, type NodeKind } from '@nodus/contracts';

import { NodeKindIndicatorsTab } from './node-kind-indicators-tab.js';

const mutate = vi.fn();

vi.mock('../api/node-kinds-api.js', () => ({
  useUpdateNodeKind: () => ({ mutate, isPending: false }),
}));
vi.mock('../../../../shared/api-client.js', () => ({
  api: vi.fn(async (url: string) => {
    if (url.includes('/workflows/types')) return [{ id: 't1', name: 'Разработка' }];
    if (url.includes('/registries')) return [{ id: 'r1', name: 'Журнал' }];
    return [];
  }),
}));
vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({
    data: [{ id: 'cf-1', name: 'Сумма', type: 'number', settings: {} }],
  }),
}));

const IND_1: FolderIndicatorDef = {
  id: '10000000-0000-4000-8000-000000000001',
  kind: 'pointer',
  name: 'Текущий этап',
  showInTree: true,
  source: {
    kind: 'folder_tasks',
    typeIds: [],
    mode: 'active_or_issued',
    order: 'newest',
    extract: { kind: 'stage' },
  },
  where: [],
};

const IND_2: FolderIndicatorDef = {
  id: '10000000-0000-4000-8000-000000000002',
  kind: 'summary',
  name: 'Готовность',
  showInTree: false,
  source: { kind: 'folder_tasks', typeIds: ['t1'] },
  where: [],
  aggregate: { fn: 'ratio', match: [{ kind: 'result_issued' }] },
};

const KIND = {
  id: 'kind-1',
  name: 'Папка',
  indicators: [IND_1, IND_2],
  actions: [],
} as unknown as NodeKind;

function renderTab(kind: NodeKind = KIND) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NodeKindIndicatorsTab kind={kind} canSetup />
    </QueryClientProvider>,
  );
}

describe('NodeKindIndicatorsTab (#865)', () => {
  afterEach(() => {
    cleanup();
    mutate.mockClear();
  });

  it('показывает пустое состояние, открывает центральное окно создания, переключает разделы и сохраняет', () => {
    renderTab({ ...KIND, indicators: [] });
    expect(screen.getByText(ui.nodeKinds.screen.metricsEmpty)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.nodeKinds.indicators.add }));
    const input = screen.getByPlaceholderText(ui.nodeKinds.indicators.namePlaceholder);
    fireEvent.change(input, { target: { value: 'Новый показатель' } });

    // Проверяем разделы центрального SettingsSplitDialog: «Условия отбора» и «Отображение».
    fireEvent.click(screen.getByRole('tab', { name: ui.nodeKinds.indicators.sectionWhere }));
    expect(screen.getByText(ui.nodeKinds.indicators.whereEmpty)).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: ui.nodeKinds.indicators.sectionDisplay }));
    fireEvent.click(screen.getByRole('switch'));

    fireEvent.click(screen.getByRole('button', { name: ui.nodeKinds.indicators.save }));

    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'kind-1',
        indicators: [
          expect.objectContaining({
            name: 'Новый показатель',
            kind: 'pointer',
            showInTree: true,
          }),
        ],
      }),
    );
  });

  it('редактирует существующую сводку, меняет порядок и удаляет показатель', () => {
    renderTab();
    expect(screen.getByText('Текущий этап')).toBeTruthy();
    expect(screen.getByText('Готовность')).toBeTruthy();

    // Редактируем сводку — рендерит поля summary в NodeKindIndicatorModeFields.
    fireEvent.click(screen.getByText('Готовность'));
    fireEvent.click(screen.getByRole('button', { name: ui.nodeKinds.indicators.save }));
    expect(mutate).toHaveBeenCalledTimes(1);

    // Сдвиг вниз первого показателя.
    const moveDownButtons = screen.getAllByLabelText(ui.nodeKinds.indicators.moveDown);
    fireEvent.click(moveDownButtons[0]!);
    expect(mutate).toHaveBeenLastCalledWith({
      id: 'kind-1',
      indicators: [IND_2, IND_1],
    });

    // Удаление первого показателя.
    const deleteButtons = screen.getAllByLabelText(ui.nodeKinds.indicators.delete);
    fireEvent.click(deleteButtons[0]!);
    expect(mutate).toHaveBeenLastCalledWith({
      id: 'kind-1',
      indicators: [IND_2],
    });
  });

  it('отображает подписи правил для реестра и всех видов сводок', () => {
    const extra: FolderIndicatorDef[] = [
      {
        id: '10000000-0000-4000-8000-000000000011',
        kind: 'pointer',
        name: 'Реестр строка',
        showInTree: false,
        source: {
          kind: 'registry_rows',
          registryId: 'r1',
          order: 'newest',
          extract: { kind: 'row_number' },
        },
        where: [],
      },
      {
        id: '10000000-0000-4000-8000-000000000012',
        kind: 'summary',
        name: 'Счётчик',
        showInTree: false,
        source: { kind: 'folder_tasks', typeIds: [] },
        where: [],
        aggregate: { fn: 'count' },
      },
      {
        id: '10000000-0000-4000-8000-000000000013',
        kind: 'summary',
        name: 'Все выданы',
        showInTree: false,
        source: { kind: 'folder_tasks', typeIds: [] },
        where: [],
        aggregate: { fn: 'all', match: [{ kind: 'result_issued' }] },
      },
      {
        id: '10000000-0000-4000-8000-000000000014',
        kind: 'summary',
        name: 'Есть задачи',
        showInTree: false,
        source: { kind: 'folder_tasks', typeIds: [] },
        where: [],
        aggregate: { fn: 'any' },
      },
      {
        id: '10000000-0000-4000-8000-000000000015',
        kind: 'summary',
        name: 'Сумма',
        showInTree: false,
        source: { kind: 'folder_tasks', typeIds: [] },
        where: [],
        aggregate: { fn: 'sum', field: 'cf.10000000-0000-4000-8000-000000000099' },
      },
    ];
    renderTab({ ...KIND, indicators: extra });
    expect(screen.getByText('Реестр строка')).toBeTruthy();
    expect(screen.getByText('Сумма')).toBeTruthy();
  });
});
