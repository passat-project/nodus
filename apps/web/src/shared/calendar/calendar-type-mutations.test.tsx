// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { DEFAULT_RESOURCE_TYPE_ACCESS, type Resource, type ResourceType } from '@nodus/contracts';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.fn();

vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

import { calendarKeys } from './calendar-keys.js';
import {
  useArchiveResource,
  useArchiveResourceType,
  useCreateResource,
  useCreateResourceType,
  useRestoreResourceType,
  useUpdateResource,
  useUpdateResourceType,
} from './calendar-type-mutations.js';

/** Создаёт deferred promise для детерминированной проверки оптимистичных обновлений и отката (I4). */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Минимальная фикстура типа ресурса. */
function makeType(): ResourceType {
  const now = '2026-12-10T06:00:00.000Z';
  return {
    id: '47000000-0000-4000-8000-000000000001',
    code: 'meeting_rooms',
    customizedAt: null,
    catalogRevision: 1,
    name: 'Переговорные',
    icon: 'DoorOpen',
    color: 'emerald',
    defaultScale: 'day',
    allowOpenEnded: false,
    allowQuantityPool: false,
    bookableInMeeting: true,
    requiresApproval: false,
    linkedResourceTypeId: null,
    linkedResourceOptional: true,
    form: { fields: [] },
    access: DEFAULT_RESOURCE_TYPE_ACCESS,
    sortOrder: 1,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    resourcesCount: 1,
    viewer: { canBook: true, canManageResources: true },
  };
}

/** Минимальная фикстура ресурса. */
function makeResource(): Resource {
  const now = '2026-12-10T06:00:00.000Z';
  return {
    id: '47000000-0000-4000-8000-000000000101',
    typeId: '47000000-0000-4000-8000-000000000001',
    name: 'Конференц-зал №11',
    subtitle: '2 этаж',
    description: null,
    color: null,
    quantity: 1,
    ownerUserId: null,
    owner: null,
    status: 'available',
    statusReason: null,
    unavailableUntil: null,
    sortOrder: 1,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    activeBookingsCount: 0,
    availableNow: 1,
    canManage: true,
  };
}

/** Обёртка QueryClientProvider для renderHook. */
function makeWrapper(qc: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

describe('calendar-type-mutations (CRUD и оптимистичный откат)', () => {
  let qc: QueryClient;

  beforeEach(() => {
    apiMock.mockReset();
    qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
  });

  it('useUpdateResourceType и useUpdateResource оптимистично правят кэш и откатывают при ошибке', async () => {
    const type = makeType();
    const res = makeResource();
    qc.setQueryData(calendarKeys.types(false), [type]);
    qc.setQueryData(calendarKeys.resources(), [res]);
    const wrapper = makeWrapper(qc);

    const pendingType = deferred<ResourceType>();
    apiMock.mockReturnValueOnce(pendingType.promise);
    const typeHook = renderHook(() => useUpdateResourceType(), { wrapper });
    act(() => typeHook.result.current.mutate({ id: type.id, patch: { name: 'Залы' } }));
    await waitFor(() =>
      expect(qc.getQueryData<ResourceType[]>(calendarKeys.types(false))?.[0]?.name).toBe('Залы'),
    );
    await act(async () => {
      pendingType.reject(new Error('409'));
      await pendingType.promise.catch(() => undefined);
    });
    await waitFor(() =>
      expect(qc.getQueryData<ResourceType[]>(calendarKeys.types(false))?.[0]?.name).toBe(
        'Переговорные',
      ),
    );

    const pendingRes = deferred<Resource>();
    apiMock.mockReturnValueOnce(pendingRes.promise);
    const resHook = renderHook(() => useUpdateResource(), { wrapper });
    act(() => resHook.result.current.mutate({ id: res.id, patch: { status: 'maintenance' } }));
    await waitFor(() =>
      expect(qc.getQueryData<Resource[]>(calendarKeys.resources())?.[0]?.status).toBe(
        'maintenance',
      ),
    );
    await act(async () => {
      pendingRes.reject(new Error('500'));
      await pendingRes.promise.catch(() => undefined);
    });
    await waitFor(() =>
      expect(qc.getQueryData<Resource[]>(calendarKeys.resources())?.[0]?.status).toBe('available'),
    );
  });

  it('create/archive/restore мутации типов и ресурсов дергают API и инвалидируют кэш', async () => {
    const type = makeType();
    const res = makeResource();
    apiMock.mockResolvedValue(type);
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
    const wrapper = makeWrapper(qc);

    const h1 = renderHook(() => useCreateResourceType(), { wrapper });
    await act(() => h1.result.current.mutateAsync({ name: 'Склады' }));
    expect(apiMock).toHaveBeenCalledWith('/resources/types', {
      method: 'POST',
      body: { name: 'Склады' },
    });
    const h2 = renderHook(() => useArchiveResourceType(), { wrapper });
    await act(() => h2.result.current.mutateAsync(type.id));
    expect(apiMock).toHaveBeenCalledWith(`/resources/types/${type.id}/archive`, {
      method: 'POST',
      body: {},
    });
    const h3 = renderHook(() => useRestoreResourceType(), { wrapper });
    await act(() => h3.result.current.mutateAsync(type.id));
    expect(apiMock).toHaveBeenCalledWith(`/resources/types/${type.id}/restore`, {
      method: 'POST',
      body: {},
    });

    apiMock.mockResolvedValue(res);
    const h4 = renderHook(() => useCreateResource(), { wrapper });
    await act(() =>
      h4.result.current.mutateAsync({ typeId: type.id, name: 'Зал №2', quantity: 1 }),
    );
    expect(apiMock).toHaveBeenCalledWith('/resources', {
      method: 'POST',
      body: { typeId: type.id, name: 'Зал №2', quantity: 1 },
    });
    const h5 = renderHook(() => useArchiveResource(), { wrapper });
    await act(() =>
      h5.result.current.mutateAsync({ id: res.id, body: { cancelFutureBookings: true } }),
    );
    expect(apiMock).toHaveBeenCalledWith(`/resources/${res.id}/archive`, {
      method: 'POST',
      body: { cancelFutureBookings: true },
    });
    expect(invalidateSpy).toHaveBeenCalled();
  });
});
