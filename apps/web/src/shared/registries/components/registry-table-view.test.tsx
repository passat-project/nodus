// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_CUSTOM_FIELD_BINDINGS,
  ui,
  type CustomFieldDefinition,
  type Registry,
  type RegistryRow,
} from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  rows: [] as RegistryRow[],
  isError: false,
  refetchSpy: vi.fn(),
  useRegistryRowsSpy: vi.fn(),
  openCardSpy: vi.fn(),
}));

vi.mock('../api/registries-api.js', () => ({
  useRegistryRows: (registryId: string, args: unknown) => {
    mocks.useRegistryRowsSpy(registryId, args);
    return {
      data: mocks.isError ? undefined : { pages: [{ items: mocks.rows, nextCursor: null }] },
      isLoading: false,
      isError: mocks.isError,
      refetch: mocks.refetchSpy,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
    };
  },
}));

vi.mock('../../lib/card-bridge.js', () => ({
  openCardViaBridge: mocks.openCardSpy,
}));

vi.mock('../../views/list-ext/saved-views-api.js', () => ({
  useFilterWorkspaceQuery: () => ({ data: undefined, isPending: false }),
  useCreateSavedView: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useUpdateSavedView: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useDeleteSavedView: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useUpsertFilterPrefs: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useApplyCompanyFilterDefaults: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
}));

vi.mock('../../views/list-ext/use-list-export-action.js', () => ({
  useListExportAction: () => vi.fn(),
}));

vi.mock('../../views/list-ext/use-list-lookups.js', () => ({
  useGroupKeyLabeler: () => (_field: string, key: unknown) => String(key ?? ''),
}));

vi.mock('../../custom-fields/filter-defs.js', () => ({
  useCustomFieldFilterDefs: () => [],
}));

vi.mock('../../views/list-toolbar.js', () => ({
  ListToolbar: ({ left, right }: { left?: ReactNode; right?: ReactNode }) => (
    <div data-testid="list-toolbar">
      {left}
      {right}
    </div>
  ),
}));

vi.mock('../../views/filter-panel-ext.js', () => ({
  FilterPanelExtSections: () => null,
}));

vi.mock('../../views/view-settings.js', () => ({
  ViewSettings: () => null,
}));

vi.mock('./registry-row-dialog.js', () => ({
  RegistryRowDialog: ({ open, row }: { open: boolean; row: RegistryRow | null }) =>
    open ? <div data-testid="row-dialog">{row ? row.id : 'create'}</div> : null,
}));

vi.mock('./registry-delete-dialog.js', () => ({
  RegistryDeleteDialog: ({ open, rowId }: { open: boolean; rowId: string | null }) =>
    open ? <div data-testid="delete-dialog">{rowId}</div> : null,
}));

import { registryRowValue } from '../../views/list-ext/list-field-values.js';
import { RegistryTableView } from './registry-table-view.js';

const REG_ID = '11111111-1111-4111-8111-111111111111';
const FIELD_TEXT_ID = '22222222-2222-4222-8222-222222222222';
const FIELD_FORMULA_ID = '33333333-3333-4333-8333-333333333333';
const EMPTY_RULE = { mode: 'all' as const, roleIds: [], departmentIds: [], userIds: [] };

const REGISTRY_FIXTURE: Registry = {
  id: REG_ID,
  name: 'Журнал регистрации',
  description: 'Учёт входящих записей',
  icon: null,
  color: null,
  titleFieldId: null,
  access: { view: EMPTY_RULE, create: EMPTY_RULE, edit: EMPTY_RULE, delete: EMPTY_RULE },
  form: { fields: [] },
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  viewer: { canView: true, canCreate: true, canEdit: true, canDelete: true, canManage: true },
};

const DEFS: CustomFieldDefinition[] = [
  {
    id: FIELD_TEXT_ID,
    number: 1,
    type: 'text',
    name: 'Предмет',
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: { ...EMPTY_CUSTOM_FIELD_BINDINGS, registryIds: [REG_ID] },
    sortOrder: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: FIELD_FORMULA_ID,
    number: 2,
    type: 'number',
    name: 'Итоговый балл',
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: { ...EMPTY_CUSTOM_FIELD_BINDINGS, registryIds: [REG_ID] },
    sortOrder: 2,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

const ROW_FIXTURE: RegistryRow = {
  id: '44444444-4444-4444-8444-444444444444',
  registryId: REG_ID,
  projectId: '55555555-5555-4555-8555-555555555555',
  nodeId: '66666666-6666-4666-8666-666666666666',
  taskId: '77777777-7777-4777-8777-777777777777',
  letterId: null,
  context: {
    project: { id: '55555555-5555-4555-8555-555555555555', name: 'Объект А' },
    node: { id: '66666666-6666-4666-8666-666666666666', name: 'Раздел 1' },
    task: { id: '77777777-7777-4777-8777-777777777777', number: 12, title: 'Проверить' },
    letter: null,
  },
  customFields: { [FIELD_TEXT_ID]: 'Запись 1', [FIELD_FORMULA_ID]: 15 },
  customFieldRefs: [],
  customFieldFormulas: {
    [FIELD_FORMULA_ID]: {
      origin: 'type',
      error: { code: 'eval_failed', message: 'Ошибка формулы' },
    },
  },
  displayTitle: 'Запись 1',
  createdBy: {
    id: '88888888-8888-4888-8888-888888888888',
    displayName: 'Сидоров',
    avatarUrl: null,
  },
  createdAt: '2026-02-10T12:00:00.000Z',
  updatedAt: '2026-02-10T12:00:00.000Z',
};

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  mocks.rows = [ROW_FIXTURE];
  mocks.isError = false;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  mocks.useRegistryRowsSpy.mockReset();
  mocks.openCardSpy.mockReset();
  mocks.refetchSpy.mockReset();
});

describe('RegistryTableView и useRegistryTableFields (#636)', () => {
  it('рендерит заголовок с showTitle, колонки-атрибуты, кнопку «Создать» и открывает диалог создания', () => {
    render(
      <RegistryTableView
        registry={REGISTRY_FIXTURE}
        definitions={DEFS}
        showTitle
        headerRight={<span data-testid="extra-action" />}
      />,
    );

    expect(screen.getByRole('heading', { name: 'Журнал регистрации' })).toBeTruthy();
    expect(screen.getByTestId('extra-action')).toBeTruthy();
    expect(screen.getByText('Предмет')).toBeTruthy();
    expect(screen.getByText('Итоговый балл')).toBeTruthy();
    expect(screen.getByText('Запись 1')).toBeTruthy();
    expect(screen.getByText('fx!')).toBeTruthy();
    expect(screen.getByText('Сидоров')).toBeTruthy();
    // «Создано» — локальный день метки времени (#1330).
    expect(screen.getByText('2026-02-10')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.registries.addRow }));
    expect(screen.getByTestId('row-dialog').textContent).toBe('create');
  });

  it('колонка «Создано» показывает локальный день, а не UTC-срез (#1330)', () => {
    // 00:30 местного 25.10 — в UTC+3 это ещё 24.10T21:30Z: slice(0, 10) показывал 2026-10-24.
    mocks.rows = [{ ...ROW_FIXTURE, createdAt: new Date(2026, 9, 25, 0, 30).toISOString() }];
    render(<RegistryTableView registry={REGISTRY_FIXTURE} definitions={DEFS} />);
    expect(screen.getByText('2026-10-25')).toBeTruthy();
  });

  it('открывает RowMenu строки с пунктами Изменить и Удалить', () => {
    render(<RegistryTableView registry={REGISTRY_FIXTURE} definitions={DEFS} />);

    fireEvent.keyDown(screen.getByRole('button', { name: ui.common.rowMenu }), { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: ui.registries.editRow }));
    expect(screen.getByTestId('row-dialog').textContent).toBe(ROW_FIXTURE.id);

    fireEvent.keyDown(screen.getByRole('button', { name: ui.common.rowMenu }), { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: ui.registries.deleteRow }));
    expect(screen.getByTestId('delete-dialog').textContent).toBe(ROW_FIXTURE.id);
  });

  it('в режиме readOnly скрывает кнопку создания и меню строки, а scope передаёт в useRegistryRows', () => {
    render(
      <RegistryTableView
        registry={REGISTRY_FIXTURE}
        definitions={DEFS}
        readOnly
        scope={{ kind: 'project', id: '55555555-5555-4555-8555-555555555555' }}
      />,
    );

    expect(screen.queryByRole('button', { name: ui.registries.addRow })).toBeNull();
    expect(screen.queryByRole('button', { name: ui.common.rowMenu })).toBeNull();
    expect(mocks.useRegistryRowsSpy).toHaveBeenCalledWith(
      REG_ID,
      expect.objectContaining({
        scopeKind: 'project',
        scopeId: '55555555-5555-4555-8555-555555555555',
      }),
    );
  });

  it('при ошибке загрузки строк передаёт isError и onRetry в DataTable', () => {
    mocks.isError = true;
    render(<RegistryTableView registry={REGISTRY_FIXTURE} definitions={DEFS} />);

    expect(screen.getByText(ui.customFields.block.loadError)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(mocks.refetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('registryRowValue (#636)', () => {
  it('извлекает системные и кастомные поля строки реестра', () => {
    expect(registryRowValue(ROW_FIXTURE, 'createdAt')).toBe('2026-02-10');
    expect(registryRowValue(ROW_FIXTURE, 'author')).toBe('88888888-8888-4888-8888-888888888888');
    expect(registryRowValue(ROW_FIXTURE, 'project')).toBe('55555555-5555-4555-8555-555555555555');
    expect(registryRowValue(ROW_FIXTURE, 'folder')).toBe('66666666-6666-4666-8666-666666666666');
    expect(registryRowValue(ROW_FIXTURE, 'task')).toBe('77777777-7777-4777-8777-777777777777');
    expect(registryRowValue(ROW_FIXTURE, `cf.${FIELD_TEXT_ID}`)).toBe('Запись 1');
    expect(registryRowValue(ROW_FIXTURE, `cf.${FIELD_FORMULA_ID}`)).toBe(15);
    expect(registryRowValue(ROW_FIXTURE, 'cf.99999999-9999-4999-8999-999999999999')).toBeNull();
  });
});
