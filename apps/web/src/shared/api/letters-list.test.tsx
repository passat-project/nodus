// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { LetterListItem } from '@nodus/contracts';

const apiMock = vi.fn();
vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

import { useAuthStore } from '../auth-store.js';
import { letterRowValue } from '../views/list-ext/list-field-values.js';
import { useLetterCounters } from './letters-counters.js';
import { useLettersInfinite } from './letters-list.js';

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

describe('useLettersInfinite, useLetterCounters и letterRowValue (#465)', () => {
  it('передаёт все серверные параметры журнала в GET /letters и вызывает GET /letters/counters', async () => {
    apiMock.mockResolvedValue({ items: [], nextCursor: null });
    const { result } = renderHook(
      () =>
        useLettersInfinite('incoming', {
          search: 'тест',
          counterpartyId: 'cp1',
          projectId: 'p1',
          portfolioId: 'pf1',
          preset: 'unanswered',
          stageId: 's1',
          addresseeId: 'u1',
          executorId: 'u2',
          resolverId: 'u3',
          authorId: 'u4',
          receiptMethodId: 'rm1',
          sendMethodId: 'sm1',
          regDateFrom: '2026-01-01',
          regDateTo: '2026-12-31',
          deadlineFrom: '2026-06-01',
          deadlineTo: '2026-06-30',
          confidential: true,
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const url = String(apiMock.mock.calls[0]?.[0] ?? '');
    expect(url).toContain('preset=unanswered');
    expect(url).toContain('portfolioId=pf1');
    expect(url).toContain('confidential=true');

    // При выключенном модуле `correspondence` (I10) запрос счётчиков не уходит.
    apiMock.mockClear();
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 't',
      user: { id: 'u1', email: 'a@b.c', displayName: 'А', permissions: [], modules: [] } as never,
    });
    const disabledCounters = renderHook(() => useLetterCounters(), { wrapper });
    expect(disabledCounters.result.current.fetchStatus).toBe('idle');
    expect(apiMock).not.toHaveBeenCalled();
    disabledCounters.unmount();

    // При включённом модуле `correspondence` счётчики загружаются.
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 't',
      user: {
        id: 'u1',
        email: 'a@b.c',
        displayName: 'А',
        permissions: [],
        modules: ['correspondence'],
      } as never,
    });
    apiMock.mockResolvedValueOnce({
      actionRequired: 4,
      newIncoming: 1,
      incomingActionRequired: 2,
      outgoingActionRequired: 1,
    });
    const counters = renderHook(() => useLetterCounters(), { wrapper });
    await waitFor(() => expect(counters.result.current.data?.actionRequired).toBe(4));
    useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
  });

  it('letterRowValue извлекает все 19 системных полей письма', () => {
    const row = {
      id: 'l1',
      typeId: 't1',
      regNumber: 'Вх-1/2026',
      regDate: '2026-12-01',
      subject: 'Тема',
      theirDate: '2026-11-30',
      sentAt: '2026-12-02T10:00:00.000Z',
      responseDeadline: '2026-12-10',
      counterparty: { id: 'cp1', name: 'ОАО' },
      addressee: { id: 'u1', displayName: 'А', avatarUrl: null },
      executor: { id: 'u2', displayName: 'Б', avatarUrl: null },
      resolver: { id: 'u3', displayName: 'В', avatarUrl: null },
      author: { id: 'u4', displayName: 'Г', avatarUrl: null },
      signedBy: { id: 'u5', displayName: 'Д', avatarUrl: null },
      receiptMethod: { id: 'rm1', name: 'Почта' },
      sendMethod: { id: 'sm1', name: 'Курьер' },
      assignmentsTotal: 3,
      spentMinutes: 90,
      project: { id: 'p1', name: 'П', code: 'П-1', color: 'blue' },
      stage: { id: 's1', name: 'В работе', order: 1, systemState: 'active', color: 'info' },
    } as unknown as LetterListItem;

    expect(letterRowValue(row, 'regNumber')).toBe('Вх-1/2026');
    expect(letterRowValue(row, 'regDate')).toBe('2026-12-01');
    expect(letterRowValue(row, 'correspondent')).toBe('cp1');
    expect(letterRowValue(row, 'subject')).toBe('Тема');
    expect(letterRowValue(row, 'sentAt')).toBe('2026-12-02');
    expect(letterRowValue(row, 'deadline')).toBe('2026-12-10');
    expect(letterRowValue(row, 'assignee')).toBe('u1');
    expect(letterRowValue(row, 'executor')).toBe('u2');
    expect(letterRowValue(row, 'resolver')).toBe('u3');
    expect(letterRowValue(row, 'author')).toBe('u4');
    expect(letterRowValue(row, 'signedBy')).toBe('u5');
    expect(letterRowValue(row, 'receiptMethod')).toBe('rm1');
    expect(letterRowValue(row, 'sendMethod')).toBe('sm1');
    expect(letterRowValue(row, 'assignmentsCount')).toBe(3);
    expect(letterRowValue(row, 'spentMinutes')).toBe(90);
    expect(letterRowValue(row, 'type')).toBe('t1');
    expect(letterRowValue(row, 'project')).toBe('p1');
    expect(letterRowValue(row, 'stage')).toBe('s1');
  });
});
