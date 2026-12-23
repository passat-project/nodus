// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Registry, RegistryRow } from '@nodus/contracts';

const apiMock = vi.hoisted(() => vi.fn());

vi.mock('../../api-client.js', () => ({
  api: apiMock,
}));

import {
  registryKeys,
  useArchiveRegistry,
  useCreateRegistry,
  useCreateRegistryRow,
  useDeleteRegistryRow,
  useRegistries,
  useRegistry,
  useRegistryAccessSummary,
  useRegistryRowLookup,
  useRegistryRows,
  useRestoreRegistry,
  useUpdateRegistry,
  useUpdateRegistryRow,
} from './registries-api.js';

const REGISTRY_ID = '11111111-1111-4111-8111-111111111111';
const ROW_ID = '22222222-2222-4222-8222-222222222222';
const EMPTY_RULE = { mode: 'all' as const, roleIds: [], departmentIds: [], userIds: [] };

const REGISTRY_FIXTURE: Registry = {
  id: REGISTRY_ID,
  name: 'Журнал учёта',
  description: null,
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

const ROW_FIXTURE: RegistryRow = {
  id: ROW_ID,
  registryId: REGISTRY_ID,
  projectId: null,
  nodeId: null,
  taskId: null,
  letterId: null,
  context: { project: null, node: null, task: null, letter: null },
  customFields: {},
  customFieldRefs: [],
  displayTitle: 'Строка 1',
  createdBy: { id: '33333333-3333-4333-8333-333333333333', displayName: 'Петров', avatarUrl: null },
  createdAt: '2026-01-02T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
};

/** Создаёт обёртку QueryClientProvider и возвращает сам клиент для проверок кэша. */
function createWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return { client, wrapper };
}

afterEach(() => {
  apiMock.mockReset();
});

describe('registryKeys и query-хуки реестров (#636)', () => {
  it('формирует детерминированные ключи кэша', () => {
    expect(registryKeys.all).toEqual(['registries']);
    expect(registryKeys.accessSummary()).toEqual(['registries', 'access-summary']);
    expect(registryKeys.list()).toEqual(['registries', 'list', { includeArchived: false }]);
    expect(registryKeys.list(true)).toEqual(['registries', 'list', { includeArchived: true }]);
    expect(registryKeys.detail(REGISTRY_ID)).toEqual(['registries', 'detail', REGISTRY_ID]);
    expect(registryKeys.rowsRoot(REGISTRY_ID)).toEqual(['registries', 'rows', REGISTRY_ID]);
    expect(registryKeys.rows(REGISTRY_ID, { limit: 20 })).toEqual([
      'registries',
      'rows',
      REGISTRY_ID,
      { limit: 20 },
    ]);
    expect(registryKeys.lookup(REGISTRY_ID, 'поиск')).toEqual([
      'registries',
      'lookup',
      REGISTRY_ID,
      { search: 'поиск' },
    ]);
  });

  it('запрашивает сводку прав, список реестров и карточку реестра', async () => {
    const { wrapper } = createWrapper();
    apiMock
      .mockResolvedValueOnce({ canManage: true, hasAnyAccess: true, visibleCount: 1 })
      .mockResolvedValueOnce([REGISTRY_FIXTURE])
      .mockResolvedValueOnce(REGISTRY_FIXTURE);

    const summary = renderHook(() => useRegistryAccessSummary(), { wrapper });
    const list = renderHook(() => useRegistries({ includeArchived: true }), { wrapper });
    const detail = renderHook(() => useRegistry(REGISTRY_ID), { wrapper });

    await waitFor(() => expect(summary.result.current.isSuccess).toBe(true));
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true));
    await waitFor(() => expect(detail.result.current.isSuccess).toBe(true));

    expect(apiMock).toHaveBeenNthCalledWith(1, '/registries/access-summary');
    expect(apiMock).toHaveBeenNthCalledWith(2, '/registries?includeArchived=true');
    expect(apiMock).toHaveBeenNthCalledWith(3, `/registries/${REGISTRY_ID}`);
  });

  it('не выполняет запросы без QueryClientProvider и при пустом id', () => {
    const summary = renderHook(() => useRegistryAccessSummary());
    const list = renderHook(() => useRegistries());
    const { wrapper } = createWrapper();
    const detail = renderHook(() => useRegistry(null), { wrapper });

    expect(summary.result.current.fetchStatus).toBe('idle');
    expect(list.result.current.fetchStatus).toBe('idle');
    expect(detail.result.current.fetchStatus).toBe('idle');
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('загружает строки с фильтрами, рамкой контекста, курсором и lookup-подсказками', async () => {
    const { wrapper } = createWrapper();
    apiMock
      .mockResolvedValueOnce({ items: [ROW_FIXTURE], nextCursor: 'cursor-2', totalCount: 2 })
      .mockResolvedValueOnce({ items: [ROW_FIXTURE], nextCursor: null, totalCount: 2 })
      .mockResolvedValueOnce({ items: [{ id: ROW_ID, label: 'Строка 1', subtitle: null }] });

    const rows = renderHook(
      () =>
        useRegistryRows(REGISTRY_ID, {
          limit: 25,
          search: '  тест ',
          scopeKind: 'project',
          scopeId: '44444444-4444-4444-8444-444444444444',
        }),
      { wrapper },
    );
    await waitFor(() => expect(rows.result.current.isSuccess).toBe(true));
    expect(apiMock).toHaveBeenNthCalledWith(
      1,
      `/registries/${REGISTRY_ID}/rows?limit=25&search=%D1%82%D0%B5%D1%81%D1%82&scopeKind=project&scopeId=44444444-4444-4444-8444-444444444444`,
    );

    await act(async () => {
      await rows.result.current.fetchNextPage();
    });
    expect(apiMock).toHaveBeenNthCalledWith(
      2,
      `/registries/${REGISTRY_ID}/rows?limit=25&search=%D1%82%D0%B5%D1%81%D1%82&scopeKind=project&scopeId=44444444-4444-4444-8444-444444444444&cursor=cursor-2`,
    );

    const lookup = renderHook(() => useRegistryRowLookup(REGISTRY_ID, ' альфа '), { wrapper });
    await waitFor(() => expect(lookup.result.current.isSuccess).toBe(true));
    expect(apiMock).toHaveBeenNthCalledWith(
      3,
      `/registries/${REGISTRY_ID}/rows/lookup?search=%D0%B0%D0%BB%D1%8C%D1%84%D0%B0`,
    );
  });

  it('placeholderData сохраняет строки при смене поиска того же реестра и сбрасывает при переключении реестра', async () => {
    const OTHER_REG_ID = '99999999-9999-4999-8999-999999999999';
    const { wrapper } = createWrapper();
    let resolveSearch!: (value: unknown) => void;
    let resolveOther!: (value: unknown) => void;

    apiMock
      .mockResolvedValueOnce({ items: [ROW_FIXTURE], nextCursor: null, totalCount: 1 })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSearch = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOther = resolve;
          }),
      );

    const { result, rerender } = renderHook(
      ({ id, search }: { id: string; search?: string }) => useRegistryRows(id, { search }),
      { initialProps: { id: REGISTRY_ID, search: '' }, wrapper },
    );

    await waitFor(() => expect(result.current.data?.pages[0]?.items).toEqual([ROW_FIXTURE]));

    // Смена поиска внутри того же реестра удерживает предыдущие строки как placeholder.
    rerender({ id: REGISTRY_ID, search: 'фильтр' });
    expect(result.current.data?.pages[0]?.items).toEqual([ROW_FIXTURE]);
    resolveSearch({ items: [ROW_FIXTURE], nextCursor: null, totalCount: 1 });
    await waitFor(() => expect(result.current.isFetching).toBe(false));

    // Переключение на другой реестр НЕ показывает строки прежнего реестра.
    rerender({ id: OTHER_REG_ID, search: '' });
    expect(result.current.data).toBeUndefined();
    resolveOther({ items: [], nextCursor: null, totalCount: 0 });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
  });
});

describe('mutation-хуки реестров и строк (#636)', () => {
  it('создаёт, обновляет (включая права и форму), архивирует и восстанавливает реестр с обновлением кэша', async () => {
    const { client, wrapper } = createWrapper();
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
    apiMock.mockResolvedValue(REGISTRY_FIXTURE);

    const createHook = renderHook(() => useCreateRegistry(), { wrapper });
    const updateHook = renderHook(() => useUpdateRegistry(), { wrapper });
    const archiveHook = renderHook(() => useArchiveRegistry(), { wrapper });
    const restoreHook = renderHook(() => useRestoreRegistry(), { wrapper });

    await act(async () => {
      await createHook.result.current.mutateAsync({ name: 'Новый', description: null });
      await updateHook.result.current.mutateAsync({
        id: REGISTRY_ID,
        body: { access: REGISTRY_FIXTURE.access, form: REGISTRY_FIXTURE.form },
      });
      await archiveHook.result.current.mutateAsync(REGISTRY_ID);
      await restoreHook.result.current.mutateAsync(REGISTRY_ID);
    });

    expect(apiMock).toHaveBeenNthCalledWith(1, '/registries', {
      method: 'POST',
      body: { name: 'Новый', description: null },
    });
    expect(apiMock).toHaveBeenNthCalledWith(2, `/registries/${REGISTRY_ID}`, {
      method: 'PATCH',
      body: { access: REGISTRY_FIXTURE.access, form: REGISTRY_FIXTURE.form },
    });
    expect(apiMock).toHaveBeenNthCalledWith(3, `/registries/${REGISTRY_ID}/archive`, {
      method: 'POST',
    });
    expect(apiMock).toHaveBeenNthCalledWith(4, `/registries/${REGISTRY_ID}/restore`, {
      method: 'POST',
    });
    expect(client.getQueryData(registryKeys.detail(REGISTRY_ID))).toEqual(REGISTRY_FIXTURE);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: registryKeys.all });
  });

  it('создаёт, обновляет и удаляет строку реестра с инвалидацией rowsRoot и lookup', async () => {
    const { client, wrapper } = createWrapper();
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
    apiMock.mockResolvedValue(ROW_FIXTURE);

    const createRow = renderHook(() => useCreateRegistryRow(REGISTRY_ID), { wrapper });
    const updateRow = renderHook(() => useUpdateRegistryRow(REGISTRY_ID), { wrapper });
    const deleteRow = renderHook(() => useDeleteRegistryRow(REGISTRY_ID), { wrapper });

    await act(async () => {
      await createRow.result.current.mutateAsync({ customFields: {} });
      await updateRow.result.current.mutateAsync({
        rowId: ROW_ID,
        body: { customFields: {} },
      });
      await deleteRow.result.current.mutateAsync(ROW_ID);
    });

    expect(apiMock).toHaveBeenNthCalledWith(1, `/registries/${REGISTRY_ID}/rows`, {
      method: 'POST',
      body: { customFields: {} },
    });
    expect(apiMock).toHaveBeenNthCalledWith(2, `/registries/${REGISTRY_ID}/rows/${ROW_ID}`, {
      method: 'PATCH',
      body: { customFields: {} },
    });
    expect(apiMock).toHaveBeenNthCalledWith(3, `/registries/${REGISTRY_ID}/rows/${ROW_ID}`, {
      method: 'DELETE',
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: registryKeys.rowsRoot(REGISTRY_ID) });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: [...registryKeys.all, 'lookup', REGISTRY_ID],
    });
  });

  it('оптимистично патчит кэш и откатывает его при ошибке мутаций реестра и строк (I4)', async () => {
    const { client, wrapper } = createWrapper();
    const listKey = registryKeys.list(false);
    const detailKey = registryKeys.detail(REGISTRY_ID);
    const rowsKey = registryKeys.rows(REGISTRY_ID, { limit: 50 });
    client.setQueryData(listKey, [REGISTRY_FIXTURE]);
    client.setQueryData(detailKey, REGISTRY_FIXTURE);
    client.setQueryData(rowsKey, {
      pages: [{ items: [ROW_FIXTURE], nextCursor: null, totalCount: 1 }],
      pageParams: [undefined],
    });

    apiMock.mockRejectedValue(new Error('network error'));
    const updateReg = renderHook(() => useUpdateRegistry(), { wrapper });
    const archiveReg = renderHook(() => useArchiveRegistry(), { wrapper });
    const restoreReg = renderHook(() => useRestoreRegistry(), { wrapper });
    const updateRow = renderHook(() => useUpdateRegistryRow(REGISTRY_ID), { wrapper });
    const deleteRow = renderHook(() => useDeleteRegistryRow(REGISTRY_ID), { wrapper });

    await act(async () => {
      await expect(
        updateReg.result.current.mutateAsync({ id: REGISTRY_ID, body: { name: 'Сломано' } }),
      ).rejects.toThrow();
      await expect(archiveReg.result.current.mutateAsync(REGISTRY_ID)).rejects.toThrow();
      await expect(restoreReg.result.current.mutateAsync(REGISTRY_ID)).rejects.toThrow();
      await expect(
        updateRow.result.current.mutateAsync({
          rowId: ROW_ID,
          body: { customFields: { f1: 'x', f2: null } },
        }),
      ).rejects.toThrow();
      await expect(deleteRow.result.current.mutateAsync(ROW_ID)).rejects.toThrow();
    });

    // После откатов кэш сохранил исходные значения.
    expect(client.getQueryData(detailKey)).toEqual(REGISTRY_FIXTURE);
    expect(client.getQueryData(listKey)).toEqual([REGISTRY_FIXTURE]);
    expect(
      (client.getQueryData(rowsKey) as { pages: Array<{ items: RegistryRow[] }> }).pages[0]?.items,
    ).toEqual([ROW_FIXTURE]);
  });
});
