// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FilterWorkspaceResponse, SavedView } from '@nodus/contracts';
import { listsStrings } from '@nodus/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { toast } from 'sonner';

import {
  savedViewsKeys,
  useCreateSavedView,
  useDeleteSavedView,
  useJournalSavedViews,
  useProjectSavedViews,
  useUpdateSavedView,
  useUpsertFilterPrefs,
} from './saved-views-api.js';

/** Хуки сохранённых настроек списков (#435): рамки чтения (журнал/проект),
 * мутации и инвалидация общего ключа после каждой. */
const server = setupServer();

const P1 = '00000000-0000-4000-8000-0000000000p1';
const U1 = '00000000-0000-4000-8000-0000000000u1';

function makeView(partial: Partial<SavedView> = {}): SavedView {
  return {
    id: '00000000-0000-4000-8000-0000000000v1',
    name: 'Переработки',
    entity: 'task',
    scope: { kind: 'journal' },
    level: 'personal',
    filter: [],
    includeColumns: false,
    sort: [],
    totals: [],
    columns: [{ field: 'number' }],
    createdAt: '2026-11-28T00:00:00.000Z',
    createdBy: U1,
    ...partial,
  };
}

function hook<T>(client: QueryClient, render: () => T) {
  return renderHook(render, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

describe('saved-views-api (#435)', () => {
  afterEach(() => server.close());

  it('журнальная рамка: entity подмешивается в запрос', async () => {
    let calledWith = '';
    server.use(
      http.get('/api/v1/views', ({ request }) => {
        calledWith = request.url;
        return HttpResponse.json([makeView()]);
      }),
    );
    server.listen({ onUnhandledRequest: 'error' });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = hook(client, () => useJournalSavedViews('task'));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calledWith).toContain('journal=true');
    expect(calledWith).toContain('entity=task');
    expect(result.current.data?.[0]?.name).toBe('Переработки');
  });

  it('рамка проекта: GET /views?projectId=', async () => {
    server.use(
      http.get('/api/v1/views', () =>
        HttpResponse.json([makeView({ scope: { kind: 'project', projectId: P1 } })]),
      ),
    );
    server.listen({ onUnhandledRequest: 'error' });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = hook(client, () => useProjectSavedViews(P1));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.[0]?.scope.kind).toBe('project');
  });

  it('создание: ответ ложится в журнальную рамку и инвалидирует всё', async () => {
    const created = makeView({ id: '00000000-0000-4000-8000-0000000000v2', name: 'Новая' });
    server.use(http.post('/api/v1/views', () => HttpResponse.json(created, { status: 201 })));
    server.listen({ onUnhandledRequest: 'error' });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Живая рамка в кэше: после мутации обязана стать invalid (перечитается).
    client.setQueryData<SavedView[]>(savedViewsKeys.journal('task'), [makeView()]);
    const frame = () => client.getQueryCache().find({ queryKey: savedViewsKeys.journal('task') })!;
    expect(frame().state.isInvalidated).toBe(false);
    const { result } = hook(client, () => useCreateSavedView());
    result.current.mutate({
      name: 'Новая',
      entity: 'task',
      scope: { kind: 'journal' },
      filter: [],
      sort: [],
      totals: [],
      columns: [],
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(client.getQueryData<SavedView[]>(savedViewsKeys.journal())).toEqual([created]);
    await waitFor(() => expect(frame().state.isInvalidated).toBe(true));
  });

  it('удаление и правка инвалидируют рамку', async () => {
    server.use(
      http.delete('/api/v1/views/:id', () => new HttpResponse(null, { status: 204 })),
      http.patch('/api/v1/views/:id', () => HttpResponse.json(makeView({ name: 'v2' }))),
    );
    server.listen({ onUnhandledRequest: 'error' });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const frameOf = () => {
      client.setQueryData<SavedView[]>(savedViewsKeys.project(P1), [makeView()]);
      return () => client.getQueryCache().find({ queryKey: savedViewsKeys.project(P1) })!;
    };
    const frame = frameOf();

    const del = hook(client, () => useDeleteSavedView());
    del.result.current.mutate('00000000-0000-4000-8000-0000000000v1');
    await waitFor(() => expect(del.result.current.isSuccess).toBe(true));
    expect(frame().state.isInvalidated).toBe(true);

    // Правка: свежая (не invalid) рамка снова помечается перечиткой.
    frameOf();
    const upd = hook(client, () => useUpdateSavedView());
    upd.result.current.mutate({
      id: '00000000-0000-4000-8000-0000000000v1',
      body: { name: 'v2', filter: [{ kind: 'system_state', state: 'closed' }] },
    });
    await waitFor(() => expect(upd.result.current.isSuccess).toBe(true));
    expect(frame().state.isInvalidated).toBe(true);
  });

  it('useUpsertFilterPrefs оптимистично обновляет workspace и откатывает с тостом при ошибке', async () => {
    const errSpy = vi.spyOn(toast, 'error').mockImplementation(() => '');
    server.use(
      http.put('/api/v1/views/prefs/:viewKey', () =>
        HttpResponse.json({ message: 'fail' }, { status: 500 }),
      ),
    );
    server.listen({ onUnhandledRequest: 'error' });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = savedViewsKeys.workspace('tasks.list', 'task');
    const initial: FilterWorkspaceResponse = {
      viewKey: 'tasks.list',
      entity: 'task',
      views: [],
      effectivePin: null,
      effectiveVisibleFields: ['title'],
      companyDefaultsMeta: {
        defaultsEpoch: 1,
        fieldsEpoch: 1,
        defaultPin: null,
        visibleFields: null,
        updatedAt: null,
      },
      canManageCompanyDefaults: false,
    };
    client.setQueryData(key, initial);
    const { result } = hook(client, () => useUpsertFilterPrefs());
    result.current.mutate({
      viewKey: 'tasks.list',
      body: { entity: 'task', pinned: { kind: 'builtin', builtinId: 'recent_14d' } },
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(client.getQueryData<FilterWorkspaceResponse>(key)).toEqual(initial);
    expect(errSpy).toHaveBeenCalledWith(listsStrings.panel.saveViewError);
    errSpy.mockRestore();
  });

  it('useCreateSavedView и useUpdateSavedView синхронно обновляют совместимый кэш workspace', async () => {
    const created = makeView({
      id: '00000000-0000-4000-8000-0000000000v3',
      level: 'company',
      scope: { kind: 'journal', viewKey: 'tasks.list' },
    });
    const promoted = { ...created, name: 'Обновлённый' };
    server.use(
      http.post('/api/v1/views', () => HttpResponse.json(created, { status: 201 })),
      http.patch('/api/v1/views/:id', () => HttpResponse.json(promoted)),
    );
    server.listen({ onUnhandledRequest: 'error' });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = savedViewsKeys.workspace('tasks.list', 'task');
    client.setQueryData<FilterWorkspaceResponse>(key, {
      viewKey: 'tasks.list',
      entity: 'task',
      views: [],
      effectivePin: null,
      effectiveVisibleFields: null,
      companyDefaultsMeta: {
        defaultsEpoch: 1,
        fieldsEpoch: 1,
        defaultPin: null,
        visibleFields: null,
        updatedAt: null,
      },
      canManageCompanyDefaults: true,
    });

    const createHook = hook(client, () => useCreateSavedView());
    await createHook.result.current.mutateAsync({
      name: created.name,
      entity: 'task',
      scope: { kind: 'journal', viewKey: 'tasks.list' },
      level: 'company',
      filter: [],
      sort: [],
      totals: [],
      columns: [],
    });
    expect(client.getQueryData<FilterWorkspaceResponse>(key)?.views).toEqual([created]);

    const updateHook = hook(client, () => useUpdateSavedView());
    await updateHook.result.current.mutateAsync({ id: created.id, body: { name: promoted.name } });
    expect(client.getQueryData<FilterWorkspaceResponse>(key)?.views).toEqual([promoted]);

    // Проектная и реестровая рамки обновляют только свой кэш workspace.
    const projKey = savedViewsKeys.workspace('projects.tasks', 'task', P1);
    const regKey = savedViewsKeys.workspace('registries.rows', 'registry_row', undefined, 'reg-1');
    const emptyMeta = {
      defaultsEpoch: 1,
      fieldsEpoch: 1,
      defaultPin: null,
      visibleFields: null,
      updatedAt: null,
    };
    client.setQueryData<FilterWorkspaceResponse>(projKey, {
      viewKey: 'projects.tasks',
      entity: 'task',
      views: [],
      effectivePin: null,
      effectiveVisibleFields: null,
      companyDefaultsMeta: emptyMeta,
      canManageCompanyDefaults: true,
    });
    client.setQueryData<FilterWorkspaceResponse>(regKey, {
      viewKey: 'registries.rows',
      entity: 'registry_row',
      views: [],
      effectivePin: null,
      effectiveVisibleFields: null,
      companyDefaultsMeta: emptyMeta,
      canManageCompanyDefaults: true,
    });
    const projView = makeView({
      id: '00000000-0000-4000-8000-0000000000v4',
      level: 'project',
      scope: { kind: 'project', projectId: P1 },
    });
    const regView = makeView({
      id: '00000000-0000-4000-8000-0000000000v5',
      entity: 'registry_row',
      level: 'personal',
      scope: { kind: 'registry', registryId: 'reg-1' },
    });
    server.use(
      http.patch('/api/v1/views/00000000-0000-4000-8000-0000000000v4', () =>
        HttpResponse.json(projView),
      ),
      http.patch('/api/v1/views/00000000-0000-4000-8000-0000000000v5', () =>
        HttpResponse.json(regView),
      ),
    );
    await updateHook.result.current.mutateAsync({ id: projView.id, body: { name: projView.name } });
    await updateHook.result.current.mutateAsync({ id: regView.id, body: { name: regView.name } });
    expect(client.getQueryData<FilterWorkspaceResponse>(projKey)?.views).toEqual([projView]);
    expect(client.getQueryData<FilterWorkspaceResponse>(regKey)?.views).toEqual([regView]);
  });

  it('useApplyCompanyFilterDefaults отменяет летящий GET /views/workspace перед записью ответа', async () => {
    const { useApplyCompanyFilterDefaults } = await import('./saved-views-api.js');
    const ws: FilterWorkspaceResponse = {
      viewKey: 'tasks.list',
      entity: 'task',
      views: [],
      effectivePin: null,
      effectiveVisibleFields: null,
      companyDefaultsMeta: {
        defaultsEpoch: 2,
        fieldsEpoch: 1,
        defaultPin: null,
        visibleFields: null,
        updatedAt: null,
      },
      canManageCompanyDefaults: true,
    };
    server.use(http.post('/api/v1/views/company-defaults/apply', () => HttpResponse.json(ws)));
    server.listen({ onUnhandledRequest: 'error' });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cancelSpy = vi.spyOn(client, 'cancelQueries');
    const { result } = hook(client, () => useApplyCompanyFilterDefaults());
    await result.current.mutateAsync({
      viewKey: 'tasks.list',
      entity: 'task',
      applyDefaultFilter: true,
      defaultViewId: null,
      defaultBuiltinId: null,
      applyVisibleFields: false,
    });
    expect(cancelSpy).toHaveBeenCalledWith({
      queryKey: savedViewsKeys.workspace('tasks.list', 'task'),
    });
    expect(
      client.getQueryData<FilterWorkspaceResponse>(savedViewsKeys.workspace('tasks.list', 'task'))
        ?.companyDefaultsMeta.defaultsEpoch,
    ).toBe(2);
  });
});
