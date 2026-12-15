// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FilterGroup, LetterBox, LetterListItem, ProcessType } from '@nodus/contracts';

const mockState = vi.hoisted(() => ({
  query: '',
  filters: {} as Record<string, unknown>,
  filterTree: null as FilterGroup | null,
  viewId: undefined as string | undefined,
  sort: [] as { field: string; dir: 'asc' | 'desc' }[],
  letterTypes: [] as ProcessType[],
  rows: [] as LetterListItem[],
  queryStatus: { isSuccess: true, isError: false, hasNextPage: false },
  lastWorkspaceArg: null as Record<string, unknown> | null,
  lastInfiniteCall: null as { box: LetterBox; filters: unknown; ext: unknown } | null,
  lastTableFieldsArg: null as Record<string, unknown> | null,
  resetExt: vi.fn(),
  applyViewExt: vi.fn(),
}));

vi.mock('../../../shared/api/letters-list.js', () => ({
  letterRows: (data: { pages?: { items: LetterListItem[] }[] } | undefined) =>
    data?.pages?.flatMap((p) => p.items) ?? [],
  useLettersInfinite: (box: LetterBox, filters: unknown, opts: { ext?: unknown }) => {
    mockState.lastInfiniteCall = { box, filters, ext: opts.ext };
    return {
      data: mockState.queryStatus.isError ? undefined : { pages: [{ items: mockState.rows }] },
      isSuccess: mockState.queryStatus.isSuccess,
      isError: mockState.queryStatus.isError,
      hasNextPage: mockState.queryStatus.hasNextPage,
    };
  },
}));

vi.mock('../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [] }),
}));

vi.mock('../../../shared/lib/use-debounced-value.js', () => ({
  useDebouncedValue: <T,>(v: T) => v,
}));

vi.mock('../../../shared/views/letter-table-fields.js', () => ({
  useLetterTableFields: (arg: Record<string, unknown>) => {
    mockState.lastTableFieldsArg = arg;
    return [
      { id: 'regNumber', label: 'Номер', defaultVisible: true },
      { id: 'counterparty', label: 'Корреспондент', defaultVisible: true },
    ];
  },
}));

vi.mock('../../../shared/views/list-ext/list-field-options.js', () => ({
  groupFieldOptions: () => [{ value: 'stage', label: 'Стадия' }],
  numericFieldOptions: () => [{ value: 'spentMinutes', label: 'Затрачено' }],
}));

vi.mock('../../../shared/views/list-ext/use-list-ext.js', () => ({
  useListExt: () => ({
    sort: mockState.sort,
    group: undefined,
    totals: [],
    params: { sort: mockState.sort, group: undefined, totals: [] },
    applyViewExt: mockState.applyViewExt,
    reset: mockState.resetExt,
  }),
}));

vi.mock('../../../shared/views/list-ext/use-list-lookups.js', () => ({
  useGroupKeyLabeler: () => () => 'Метка',
}));

vi.mock('../../../shared/views/use-filter-workspace.js', () => ({
  useFilterWorkspace: (arg: Record<string, unknown>) => {
    mockState.lastWorkspaceArg = arg;
    return {
      query: mockState.query,
      setQuery: vi.fn((q: string) => {
        mockState.query = q;
      }),
      filters: mockState.filters,
      setFilter: vi.fn((id: string, val: unknown) => {
        mockState.filters = { ...mockState.filters, [id]: val };
      }),
      setFilters: vi.fn((next: Record<string, unknown>) => {
        mockState.filters = next;
      }),
      resetAll: vi.fn(() => {
        mockState.query = '';
        mockState.filters = {};
        mockState.filterTree = null;
        mockState.viewId = undefined;
      }),
      serverFilter: {
        filterTree: mockState.filterTree,
        viewId: mockState.viewId,
      },
    };
  },
}));

vi.mock('../../../shared/views/use-letter-filter-defs.js', () => ({
  LETTER_DEFAULT_VISIBLE_FIELDS: ['stage', 'correspondent'],
  LETTER_EXCLUDE_FROM_SERVER_TREE: new Set([
    'preset',
    'mine',
    'overdue',
    'portfolio',
    'confidential',
  ]),
  useLetterFilterDefs: () => [
    {
      id: 'confidential',
      label: 'ДСП',
      type: 'select',
      match: (item: LetterListItem, val: unknown) =>
        val === 'yes' ? Boolean(item.confidential) : true,
    },
  ],
}));

vi.mock('../api/letters-queries.js', () => ({
  useLetterTypes: () => ({ data: mockState.letterTypes }),
}));

import { useLettersJournalState } from './use-letters-journal-state.js';

/** Обёртка с чистым QueryClient для тестирования хука журнала писем. */
function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** Создаёт тестовую строку письма. */
function makeRow(id: string, subject = 'Письмо'): LetterListItem {
  return {
    id,
    subject,
    stage: { id: 'st-1', name: 'В работе', order: 1 },
    counterparty: { id: 'cp-1', name: 'ООО Тест' },
    project: null,
    receiptMethod: null,
    sendMethod: null,
    confidential: false,
  } as unknown as LetterListItem;
}

beforeEach(() => {
  mockState.query = '';
  mockState.filters = {};
  mockState.filterTree = null;
  mockState.viewId = undefined;
  mockState.sort = [];
  mockState.letterTypes = [];
  mockState.rows = [];
  mockState.queryStatus = { isSuccess: true, isError: false, hasNextPage: false };
  mockState.lastWorkspaceArg = null;
  mockState.lastInfiniteCall = null;
  mockState.lastTableFieldsArg = null;
  vi.clearAllMocks();
});

describe('useLettersJournalState: инициализация по ящикам и bridges', () => {
  it('инициализирует incoming/outgoing/new, columnsBridge и extBridge на десктопе', () => {
    const { result, rerender } = renderHook(
      ({ box, mobile }: { box: LetterBox; mobile: boolean }) => useLettersJournalState(box, mobile),
      { initialProps: { box: 'incoming', mobile: false }, wrapper },
    );

    expect(result.current.viewKey).toBe('letters.incoming');
    expect(result.current.pristine).toBe(true);
    expect(result.current.countLabel).toBe('0');
    expect(mockState.lastWorkspaceArg?.columnsBridge).toBeDefined();

    const extBridge = mockState.lastWorkspaceArg?.extBridge as {
      getExtSnapshot: () => { columns: { field: string }[] };
    };
    expect(extBridge.getExtSnapshot().columns.map((c) => c.field)).toEqual([
      'regNumber',
      'correspondent',
    ]);

    rerender({ box: 'outgoing', mobile: true });
    expect(result.current.viewKey).toBe('letters.outgoing');
    expect(mockState.lastWorkspaceArg?.columnsBridge).toBeUndefined();
    expect(mockState.lastWorkspaceArg?.extBridge).toBeUndefined();

    mockState.filters = { preset: 'closed_unregistered' };
    rerender({ box: 'new', mobile: false });
    expect(result.current.viewKey).toBe('letters.new');
    expect(mockState.lastTableFieldsArg?.showClosedReason).toBe(true);
  });

  it('вычисляет canCreateOutgoing, serverSort, failed и countLabel с пагинацией', () => {
    mockState.letterTypes = [
      { id: 't-1', direction: 'outgoing', viewer: { canCreate: true }, name: 'Исх', icon: 'mail' },
    ] as unknown as ProcessType[];
    mockState.sort = [{ field: 'correspondent', dir: 'desc' }];
    mockState.rows = [makeRow('l-1')];
    mockState.queryStatus = { isSuccess: true, isError: false, hasNextPage: true };

    const { result, rerender } = renderHook(() => useLettersJournalState('outgoing', false), {
      wrapper,
    });
    expect(result.current.canCreateOutgoing).toBe(true);
    expect(result.current.serverSort).toEqual({ field: 'counterparty', dir: 'desc' });
    expect(result.current.countLabel).toBe('1+');
    expect(result.current.failed).toBe(false);

    mockState.queryStatus = { isSuccess: false, isError: true, hasNextPage: false };
    rerender();
    expect(result.current.failed).toBe(true);
    expect(result.current.countLabel).toBeUndefined();
  });
});

describe('useLettersJournalState: фильтры, filterTree/viewId и сброс', () => {
  it('пробрасывает filterTree, viewId, поиск и extras, а при сбросе возвращает pristine', () => {
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'subject', op: 'contains', value: 'фасад' }],
    };
    mockState.query = '  акт ';
    mockState.filters = { mine: 'yes', confidential: 'yes' };
    mockState.filterTree = tree;
    mockState.viewId = 'view-42';

    const { result, rerender } = renderHook(() => useLettersJournalState('incoming', false), {
      wrapper,
    });

    expect(result.current.serverFilters).toEqual({
      preset: 'mine',
      confidential: true,
      search: 'акт',
    });
    expect(mockState.lastInfiniteCall?.ext).toMatchObject({
      filter: [],
      filterTree: tree,
      viewId: 'view-42',
    });
    expect(result.current.pristine).toBe(false);

    result.current.toolbar.setFilter('confidential', undefined);
    result.current.toolbar.resetAll();
    rerender();
    expect(result.current.serverFilters).toEqual({});
    expect(mockState.lastInfiniteCall?.ext).toMatchObject({
      filterTree: null,
      viewId: undefined,
    });
    expect(result.current.pristine).toBe(true);
  });
});
