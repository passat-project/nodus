// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Absence, AbsenceList } from '@nodus/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import { absencesKeys } from '../../../shared/absences/absences-keys.js';
import { api } from '../../../shared/api-client.js';
import { useCreateAbsence, useDeleteAbsence, useUpdateAbsence } from './absences-api.js';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../../../shared/api-client.js', () => ({
  api: vi.fn(),
  ApiError: class extends Error {},
}));

/**
 * Оптимистичность графика отсутствий (#1097, I4): полоса появляется, двигается
 * и исчезает ДО ответа сервера; отказ возвращает прежний график. Детерминированно
 * — управляемые отложенные ответы вместо ожиданий по времени.
 */
const USER = '00000000-0000-4000-8000-000000000001';
const KEY = absencesKeys.window('2026-12-01', '2026-12-31');

const absence = (patch: Partial<Absence> = {}): Absence => ({
  id: 'a1',
  userId: USER,
  type: 'vacation',
  status: 'confirmed',
  startDate: '2026-12-10',
  endDate: '2026-12-14',
  startTime: null,
  endTime: null,
  comment: null,
  decisionComment: null,
  decidedBy: null,
  decidedAt: null,
  substitute: null,
  createdBy: null,
  canEdit: true,
  canApprove: false,
  createdAt: '2026-12-01T08:00:00.000Z',
  updatedAt: '2026-12-01T08:00:00.000Z',
  ...patch,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(items: Absence[]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData<AbsenceList>(KEY, { items, nextCursor: null });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const cached = () => queryClient.getQueryData<AbsenceList>(KEY)?.items ?? [];
  return { queryClient, wrapper, cached };
}

describe('мутации графика отсутствий: оптимистичность и откат', () => {
  // Тело в скобках: возвращённую из хука функцию vitest вызвал бы как очистку.
  beforeEach(() => {
    vi.mocked(api).mockReset();
  });

  it('создание: полоса в кэше окна до ответа сервера; запись вне окна в него не попадает', async () => {
    const { wrapper, cached } = setup([]);
    const pending = deferred<unknown>();
    vi.mocked(api).mockReturnValue(pending.promise as never);
    const { result } = renderHook(() => useCreateAbsence(), { wrapper });

    act(() => {
      result.current.mutate({
        userId: USER,
        type: 'sick',
        startDate: '2026-12-08',
        endDate: null,
      });
    });
    await waitFor(() => expect(cached()).toHaveLength(1));
    expect(cached()[0]).toMatchObject({ type: 'sick', startDate: '2026-12-08', endDate: null });
    expect(cached()[0]?.id.startsWith('optimistic-')).toBe(true);

    act(() => {
      result.current.mutate({
        userId: USER,
        type: 'vacation',
        startDate: '2027-03-01',
        endDate: '2027-03-14',
      });
    });
    await waitFor(() => expect(vi.mocked(api)).toHaveBeenCalledTimes(2));
    expect(cached()).toHaveLength(1);
  });

  it('перенос: новые даты в кэше до ответа; отказ сервера возвращает прежние', async () => {
    const { wrapper, cached } = setup([absence()]);
    const pending = deferred<unknown>();
    vi.mocked(api).mockReturnValue(pending.promise as never);
    const { result } = renderHook(() => useUpdateAbsence(), { wrapper });

    act(() => {
      result.current.mutate({
        id: 'a1',
        patch: { startDate: '2026-12-12', endDate: '2026-12-16' },
      });
    });
    await waitFor(() => expect(cached()[0]?.startDate).toBe('2026-12-12'));
    expect(cached()[0]?.endDate).toBe('2026-12-16');

    // Сверка с сервером после отказа отдаёт то же, что было до правки.
    vi.mocked(api).mockResolvedValue({ items: [absence()], nextCursor: null } as never);
    await act(async () => {
      pending.reject(new Error('forbidden'));
      await pending.promise.catch(() => undefined);
    });
    await waitFor(() => expect(cached()[0]?.startDate).toBe('2026-12-10'));
    expect(cached()[0]?.endDate).toBe('2026-12-14');
  });

  it('удаление: полоса исчезает до ответа сервера', async () => {
    const { wrapper, cached } = setup([absence(), absence({ id: 'a2' })]);
    const pending = deferred<unknown>();
    vi.mocked(api).mockReturnValue(pending.promise as never);
    const { result } = renderHook(() => useDeleteAbsence(), { wrapper });

    act(() => {
      result.current.mutate('a1');
    });
    await waitFor(() => expect(cached().map((item) => item.id)).toEqual(['a2']));
    expect(vi.mocked(api)).toHaveBeenCalledWith('/absences/a1', { method: 'DELETE' });
  });

  it('успешное создание подменяет tempId реальной записью и применяет сдвинутые отпуска (#1171)', async () => {
    const vacation = absence({ id: 'v1', startDate: '2026-12-10', endDate: '2026-12-14' });
    const shifted = absence({ id: 'v1', startDate: '2026-12-10', endDate: '2026-12-17' });
    const created = absence({
      id: 's1',
      type: 'sick',
      startDate: '2026-12-11',
      endDate: '2026-12-13',
    });
    const { wrapper, cached } = setup([vacation]);
    vi.mocked(api).mockResolvedValueOnce({ ...created, adjusted: [shifted] } as never);
    const { result } = renderHook(() => useCreateAbsence(), { wrapper });

    act(() => {
      result.current.mutate({
        userId: USER,
        type: 'sick',
        startDate: '2026-12-11',
        endDate: '2026-12-13',
      });
    });
    await waitFor(() => expect(cached().some((item) => item.id === 's1')).toBe(true));
    expect(cached().some((item) => item.id.startsWith('optimistic-'))).toBe(false);
    expect(cached().find((item) => item.id === 'v1')?.endDate).toBe('2026-12-17');
  });

  it('перенос за пределы окна убирает запись из кэша этого окна (#1171)', async () => {
    const { wrapper, cached } = setup([absence()]);
    const pending = deferred<unknown>();
    vi.mocked(api).mockReturnValue(pending.promise as never);
    const { result } = renderHook(() => useUpdateAbsence(), { wrapper });

    act(() => {
      result.current.mutate({
        id: 'a1',
        patch: { startDate: '2027-02-01', endDate: '2027-02-05' },
      });
    });
    await waitFor(() => expect(cached()).toHaveLength(0));
  });
});
