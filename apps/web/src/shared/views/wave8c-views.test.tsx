// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react';
import { useRef, type ReactNode } from 'react';
import type { FilterGroup, FilterWorkspaceResponse } from '@nodus/contracts';

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));
vi.mock('../api-client.js', () => ({ api: apiMock }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { sanitizeFilterTree } from './advanced-filter-sanitize.js';
import { DataTableHeader } from './data-table-header.js';
import { savedViewsKeys, useUpsertFilterPrefs } from './list-ext/saved-views-api.js';
import { useFilterWorkspaceState } from './use-filter-workspace-state.js';
import { useInfiniteSentinel } from './use-infinite-sentinel.js';
import { createViewStoreColumnsBridge } from './view-store-columns-bridge.js';
import { useViewStore } from './view-store.js';

/** Создаёт базовый объект `FilterWorkspaceResponse` для тестов гонки предпочтений. */
function makeWorkspace(visibleFields: string[]): FilterWorkspaceResponse {
  return {
    viewKey: 'tasks.list',
    entity: 'task',
    views: [],
    effectiveVisibleFields: visibleFields,
    effectivePin: null,
    companyDefaultsMeta: {
      defaultsEpoch: 1,
      fieldsEpoch: 1,
      defaultPin: null,
      visibleFields: null,
      updatedAt: null,
    },
    canManageCompanyDefaults: false,
  };
}

/** Проверки видов, таблицы, сентинела и санитизации расширенного фильтра (W10-25..W10-29). */
describe('shared/views hardening (W10-25..W10-29)', () => {
  afterEach(() => {
    cleanup();
  });
  it('W10-25: createViewStoreColumnsBridge применяет порядок и видимость атомарно через applyColumnsLayout', () => {
    const spy = vi.spyOn(useViewStore.getState(), 'applyColumnsLayout');
    const bridge = createViewStoreColumnsBridge('tasks.list', 'task', [
      { id: 'title', defaultVisible: true },
      { id: 'status', defaultVisible: true },
      { id: 'dueDate', defaultVisible: false },
    ]);

    bridge.applyColumns(['dueDate', 'title']);

    expect(spy).toHaveBeenCalledTimes(1);
    const prefs = useViewStore.getState().views['tasks.list'];
    expect(prefs?.dueDate).toMatchObject({ visible: true, order: 0 });
    expect(prefs?.title).toMatchObject({ visible: true, order: 1 });
    expect(prefs?.status).toMatchObject({ visible: false, order: 2 });
    spy.mockRestore();
  });

  it('W10-25: при смене скоупа и уходе columnsBridge в undefined откат колонок идёт в старый мост', () => {
    const restoreOld = vi.fn();
    const restoreNew = vi.fn();
    const oldBridge = {
      snapshotColumns: () => ['title'],
      snapshotLocalColumns: () => ['title', 'status'],
      applyColumns: vi.fn(),
      restoreLocalColumns: restoreOld,
    };
    const newBridge = {
      snapshotColumns: () => ['subject'],
      snapshotLocalColumns: () => ['subject'],
      applyColumns: vi.fn(),
      restoreLocalColumns: restoreNew,
    };

    const { result, rerender } = renderHook(
      ({ viewKey, bridge }: { viewKey: string; bridge: typeof oldBridge | undefined }) =>
        useFilterWorkspaceState({
          viewKey,
          workspace: undefined,
          cachedInitial: undefined,
          builtinPresets: [],
          columnsBridge: bridge,
        }),
      {
        initialProps: {
          viewKey: 'letters.incoming',
          bridge: oldBridge as typeof oldBridge | undefined,
        },
      },
    );

    act(() => {
      result.current.applySavedView({
        id: 'v-1',
        name: 'Вид',
        entity: 'letter',
        scope: { kind: 'journal', viewKey: 'letters.incoming' },
        level: 'personal',
        filter: [],
        includeColumns: true,
        columns: [{ field: 'title' }],
        sort: [],
        totals: [],
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-20T00:00:00.000Z',
      } as never);
    });
    expect(oldBridge.applyColumns).toHaveBeenCalledWith(['title']);

    // Смена вкладки: откат должен пройти в старый мост, а не записать старые ID в новый мост.
    rerender({ viewKey: 'letters.outgoing', bridge: newBridge });
    expect(restoreOld).toHaveBeenCalledWith(['title', 'status']);
    expect(restoreNew).not.toHaveBeenCalled();

    // Переход list -> kanban (columnsBridge = undefined): откат также выполняется в захваченный мост.
    act(() => {
      result.current.applySavedView({
        id: 'v-2',
        name: 'Вид 2',
        entity: 'letter',
        scope: { kind: 'journal', viewKey: 'letters.outgoing' },
        level: 'personal',
        filter: [],
        includeColumns: true,
        columns: [{ field: 'subject' }],
        sort: [],
        totals: [],
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-20T00:00:00.000Z',
      } as never);
    });
    rerender({ viewKey: 'tasks.kanban', bridge: undefined });
    expect(restoreNew).toHaveBeenCalledWith(['subject']);
  });

  it('W10-26: DataTableHeader снимает глобальные слушатели drag при unmount и экранирует спецсимволы fieldId', () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const { container, unmount } = render(
      <div>
        <DataTableHeader
          fields={[
            { id: 'cf.a"b', label: 'Поле А', width: 120, visible: true, defaultVisible: true },
            { id: 'status', label: 'Статус', width: 120, visible: true, defaultVisible: true },
          ]}
          headerChecked={false}
          hasActions={false}
          style={{ gridTemplateColumns: '32px 120px 120px' }}
          onToggleAll={vi.fn()}
          onResize={vi.fn()}
          onAutoFit={vi.fn()}
          onCycleSort={vi.fn()}
          onReorder={vi.fn()}
        />
        <div data-cell-field='cf.a"b' />
      </div>,
    );

    const headerCell = container.querySelector('[data-header-field]') as HTMLElement;
    fireEvent.pointerDown(headerCell, { button: 0, clientX: 10 });
    fireEvent.pointerMove(window, { clientX: 40 });
    expect(document.body.style.cursor).toBe('grabbing');

    unmount();

    expect(document.body.style.cursor).toBe('');
    expect(document.body.style.userSelect).toBe('');
    expect(removeSpy).toHaveBeenCalledWith('pointermove', expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith('pointerup', expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith('pointercancel', expect.any(Function));
    removeSpy.mockRestore();
  });

  it('W10-27: useInfiniteSentinel подключает IntersectionObserver после смены mounted false -> true', () => {
    const observe = vi.fn();
    const disconnect = vi.fn();
    const origIO = globalThis.IntersectionObserver;
    class MockIntersectionObserver {
      observe = observe;
      disconnect = disconnect;
      unobserve = vi.fn();
      takeRecords = vi.fn(() => []);
      root = null;
      rootMargin = '';
      thresholds: number[] = [];
    }
    globalThis.IntersectionObserver =
      MockIntersectionObserver as unknown as typeof IntersectionObserver;

    try {
      const containerEl = document.createElement('div');
      const sentinelEl = document.createElement('div');
      const { rerender } = renderHook(
        ({ mounted }: { mounted: boolean }) => {
          const cRef = useRef<HTMLDivElement | null>(mounted ? containerEl : null);
          const sRef = useRef<HTMLDivElement | null>(mounted ? sentinelEl : null);
          cRef.current = mounted ? containerEl : null;
          sRef.current = mounted ? sentinelEl : null;
          useInfiniteSentinel(cRef, sRef, {
            hasNextPage: true,
            isFetchingNextPage: false,
            onLoadMore: vi.fn(),
            mounted,
          });
        },
        { initialProps: { mounted: false } },
      );

      expect(observe).not.toHaveBeenCalled();
      rerender({ mounted: true });
      expect(observe).toHaveBeenCalledWith(sentinelEl);
    } finally {
      globalThis.IntersectionObserver = origIO;
    }
  });

  it('W10-28: useUpsertFilterPrefs не затирает более свежее состояние устаревшим ответом из гонки', async () => {
    let resolveFirst!: (val: FilterWorkspaceResponse) => void;
    let resolveSecond!: (val: FilterWorkspaceResponse) => void;
    apiMock
      .mockImplementationOnce(
        () =>
          new Promise<FilterWorkspaceResponse>((res) => {
            resolveFirst = res;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<FilterWorkspaceResponse>((res) => {
            resolveSecond = res;
          }),
      );

    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const key = savedViewsKeys.workspace('tasks.list', 'task');
    qc.setQueryData(key, makeWorkspace(['status']));

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useUpsertFilterPrefs(), { wrapper });

    act(() => {
      result.current.mutate({
        viewKey: 'tasks.list',
        body: { entity: 'task', visibleFields: ['status', 'priority'] },
      });
      result.current.mutate({
        viewKey: 'tasks.list',
        body: { entity: 'task', visibleFields: ['status', 'priority', 'assignee'] },
      });
    });

    await vi.waitFor(() => {
      expect(apiMock).toHaveBeenCalledTimes(2);
    });

    await act(async () => {
      resolveSecond(makeWorkspace(['status', 'priority', 'assignee']));
      await Promise.resolve();
    });
    await act(async () => {
      resolveFirst(makeWorkspace(['status', 'priority']));
      await Promise.resolve();
    });

    const finalWs = qc.getQueryData<FilterWorkspaceResponse>(key);
    expect(finalWs?.effectiveVisibleFields).toEqual(['status', 'priority', 'assignee']);
  });

  it('W10-29: sanitizeFilterTree вырезает пустые правила и пустые подгруппы, сохраняя валидные', () => {
    const dirty: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'title', op: 'contains' },
        { kind: 'rule', field: 'dueDate', op: 'between', value: {} },
        { kind: 'rule', field: 'status', op: 'in', value: [] },
        { kind: 'rule', field: 'assignee', op: 'empty' },
        {
          kind: 'group',
          logic: 'or',
          items: [{ kind: 'rule', field: 'title', op: 'eq', value: '   ' }],
        },
        {
          kind: 'group',
          logic: 'or',
          items: [
            { kind: 'rule', field: 'amount', op: 'between', value: { from: 100 } },
            { kind: 'rule', field: 'createdAt', op: 'date_relative', value: { preset: 'today' } },
          ],
        },
      ],
    };

    const cleaned = sanitizeFilterTree(dirty);
    expect(cleaned.items).toHaveLength(2);
    expect(cleaned.items[0]).toEqual({ kind: 'rule', field: 'assignee', op: 'empty' });
    expect(cleaned.items[1]).toEqual({
      kind: 'group',
      logic: 'or',
      items: [
        { kind: 'rule', field: 'amount', op: 'between', value: { from: 100 } },
        { kind: 'rule', field: 'createdAt', op: 'date_relative', value: { preset: 'today' } },
      ],
    });
  });
});
