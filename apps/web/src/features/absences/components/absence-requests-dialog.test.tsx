// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  EMPTY_UNREAD_BUCKETS,
  Permission,
  type AbsenceCounters,
  type AbsenceRequestItem,
  type AbsenceRequestsResponse,
} from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { absencesKeys } from '../../../shared/absences/absences-keys.js';
import { notificationsKeys } from '../../../shared/notifications-keys.js';
import { AbsenceRequestsDialog } from './absence-requests-dialog.js';

const apiMock = vi.hoisted(() => vi.fn());
const authState = vi.hoisted(() => ({
  user: { id: 'hr-1', modules: ['absences'], permissions: [] as string[] },
}));
vi.mock('../../../shared/api-client.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, api: apiMock };
});

vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: (selector: (s: typeof authState) => unknown) => selector(authState),
}));

const TODAY = '2026-12-15';

function makeItem(patch: Partial<AbsenceRequestItem> = {}): AbsenceRequestItem {
  return {
    absence: {
      id: '11111111-1111-4111-8111-111111111111',
      userId: 'emp-1',
      type: 'vacation',
      status: 'planned',
      startDate: '2026-12-16',
      endDate: '2026-12-20',
      startTime: null,
      endTime: null,
      comment: 'Семейные планы',
      decisionComment: null,
      decidedBy: null,
      decidedAt: null,
      substitute: null,
      createdBy: { id: 'emp-1', displayName: 'Иванов Пётр Олегович', avatarUrl: null },
      canEdit: true,
      canApprove: true,
      createdAt: '2026-12-10T08:00:00.000Z',
      updatedAt: '2026-12-10T08:00:00.000Z',
      ...patch.absence,
    },
    employee: { id: 'emp-1', displayName: 'Иванов Пётр Олегович', avatarUrl: null },
    departmentId: 'dept-1',
    departmentName: 'Отдел КЖ',
    urgency: 'urgent',
    daysUntilStart: 1,
    unread: false,
    departmentOverlapCount: 2,
    overlappingVacations: [],
    ...patch,
  };
}

function makeCounters(patch: Partial<AbsenceCounters> = {}): AbsenceCounters {
  return {
    buckets: { ...EMPTY_UNREAD_BUCKETS, important: 1 },
    inbox: { ...EMPTY_UNREAD_BUCKETS, important: 1 },
    mine: { ...EMPTY_UNREAD_BUCKETS },
    canApprove: true,
    ...patch,
  };
}

function renderDialog(
  client: QueryClient,
  props: Partial<Parameters<typeof AbsenceRequestsDialog>[0]> = {},
) {
  return render(
    <QueryClientProvider client={client}>
      <AbsenceRequestsDialog
        open
        today={TODAY}
        departments={[
          { id: 'dept-1', name: 'Отдел КЖ', depth: 0, isActive: true, headId: null, deputyIds: [] },
        ]}
        onClose={vi.fn()}
        onOpenAbsence={vi.fn()}
        onGoToTimeline={vi.fn()}
        onResubmit={vi.fn()}
        {...props}
      />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  apiMock.mockReset();
  authState.user = { id: 'hr-1', modules: ['absences'], permissions: [] };
});

describe('AbsenceRequestsDialog (#1485)', () => {
  it('оптимистично убирает строку при одобрении до ответа сервера и откатывает при ошибке (I4)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const item = makeItem();
    client.setQueryData(absencesKeys.counters(), makeCounters());

    let rejectApprove!: (err: Error) => void;
    apiMock.mockImplementation((path: string, opts?: { method?: string }) => {
      if (path.startsWith('/absences/counters')) return Promise.resolve(makeCounters());
      if (path.startsWith('/absences/requests')) {
        return Promise.resolve({
          items: [item],
          nextCursor: null,
        } satisfies AbsenceRequestsResponse);
      }
      if (path.endsWith('/approve') && opts?.method === 'POST') {
        return new Promise((_res, rej) => {
          rejectApprove = rej;
        });
      }
      return Promise.resolve({});
    });

    renderDialog(client);
    await screen.findByText('Иванов Пётр');
    expect(screen.getByText('В отделе отсутствует ещё 2 сотрудника')).toBeTruthy();

    // Кликаем «Одобрить» — запрос в полёте, строка должна исчезнуть сразу (оптимистичный UI I4).
    fireEvent.click(screen.getByRole('button', { name: 'Одобрить' }));
    await waitFor(() => {
      expect(screen.queryByText('Иванов Пётр')).toBeNull();
    });

    // Отказ сервера — строка возвращается обратно.
    rejectApprove(new Error('Network fail'));
    await screen.findByText('Иванов Пётр');
  });

  it('инлайн-отказ требует непустую причину и отправляет POST /reject', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const item = makeItem();
    client.setQueryData(absencesKeys.counters(), makeCounters());

    apiMock.mockImplementation((path: string) => {
      if (path.startsWith('/absences/counters')) return Promise.resolve(makeCounters());
      if (path.startsWith('/absences/requests')) {
        return Promise.resolve({
          items: [item],
          nextCursor: null,
        } satisfies AbsenceRequestsResponse);
      }
      return Promise.resolve({
        ...item.absence,
        status: 'rejected',
        decisionComment: 'Сдача проекта',
      });
    });

    renderDialog(client);
    await screen.findByText('Иванов Пётр');

    fireEvent.click(screen.getByRole('button', { name: 'Отклонить' }));
    const submitBtn = screen.getByRole('button', { name: 'Отклонить заявку' }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    const input = screen.getByPlaceholderText('Укажите причину отказа (обязательно)');
    fireEvent.change(input, { target: { value: 'Сдача проекта' } });
    expect(submitBtn.disabled).toBe(false);

    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith(
        `/absences/${item.absence.id}/reject`,
        expect.objectContaining({ method: 'POST', body: { comment: 'Сдача проекта' } }),
      );
    });
  });

  it('больничный поверх оформленного отпуска открывает шаг ст. 171 ТК РБ перед одобрением', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const sickItem = makeItem({
      absence: {
        ...makeItem().absence,
        type: 'sick',
      },
      overlappingVacations: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          startDate: '2026-12-14',
          endDate: '2026-12-25',
          overlapDays: 5,
          canCut: true,
        },
      ],
    });
    client.setQueryData(absencesKeys.counters(), makeCounters());

    apiMock.mockImplementation((path: string) => {
      if (path.startsWith('/absences/counters')) return Promise.resolve(makeCounters());
      if (path.startsWith('/absences/requests')) {
        return Promise.resolve({
          items: [sickItem],
          nextCursor: null,
        } satisfies AbsenceRequestsResponse);
      }
      return Promise.resolve({ ...sickItem.absence, status: 'confirmed', adjusted: [] });
    });

    renderDialog(client);
    await screen.findByText('Больничный');

    fireEvent.click(screen.getByRole('button', { name: 'Одобрить' }));
    // До подтверждения сдвига запрос /approve не отправляется.
    expect(screen.getByText('Больничный приходится на отпуск')).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/approve'),
      expect.anything(),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить и сдвинуть отпуск' }));
    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith(
        `/absences/${sickItem.absence.id}/approve`,
        expect.objectContaining({ method: 'POST', body: { vacationAdjust: 'extend' } }),
      );
    });
  });

  it('вкладка «Мои» показывает причину отказа, «Подать заново» и «Прочитать все»', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onResubmit = vi.fn();
    const rejectedItem = makeItem({
      absence: {
        ...makeItem().absence,
        userId: 'hr-1',
        status: 'rejected',
        decisionComment: 'Наложилось на аудит',
        decidedBy: { id: 'hr-2', displayName: 'Карпович Ольга Игоревна', avatarUrl: null },
        canEdit: false,
        canApprove: false,
      },
      unread: true,
    });
    const mineCounters = makeCounters({
      canApprove: false,
      inbox: { ...EMPTY_UNREAD_BUCKETS },
      mine: { ...EMPTY_UNREAD_BUCKETS, important: 1 },
      buckets: { ...EMPTY_UNREAD_BUCKETS, important: 1 },
    });
    client.setQueryData(absencesKeys.counters(), mineCounters);

    apiMock.mockImplementation((path: string) => {
      if (path.startsWith('/absences/counters')) return Promise.resolve(mineCounters);
      if (path.startsWith('/absences/requests')) {
        return Promise.resolve({ items: [rejectedItem], nextCursor: null });
      }
      return Promise.resolve(undefined);
    });

    renderDialog(client, { initialTab: 'mine', onResubmit });
    await screen.findByText('Наложилось на аудит');
    expect(screen.getByText('Новое')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Прочитать все' }));
    await waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith('/absences/requests/seen', {
        method: 'POST',
        body: { all: true },
      });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Подать заново' }));
    expect(onResubmit).toHaveBeenCalledWith(rejectedItem.absence);
  });

  it('открывает вкладку «Входящие» по праву absence.approve даже до загрузки counters (W9-21)', async () => {
    authState.user = {
      id: 'hr-1',
      modules: ['absences'],
      permissions: [Permission.ABSENCE_APPROVE],
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const item = makeItem();
    apiMock.mockImplementation((path: string) => {
      if (path.startsWith('/absences/counters')) return Promise.reject(new Error('temporary 503'));
      if (path.startsWith('/absences/requests')) {
        return Promise.resolve({
          items: [item],
          nextCursor: null,
        } satisfies AbsenceRequestsResponse);
      }
      return Promise.resolve({});
    });

    renderDialog(client);
    await screen.findByText('Иванов Пётр');
    expect(apiMock).toHaveBeenCalledWith(expect.stringContaining('tab=inbox'));
    expect(screen.getByRole('radio', { name: /Входящие/ }).getAttribute('aria-checked')).toBe(
      'true',
    );
  });

  it('при открытии на конкретной заявке гасит уведомления sourceType: absence и инвалидирует кэш (W14-14)', async () => {
    const origScroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = vi.fn();
    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
      const item = makeItem();
      client.setQueryData(absencesKeys.counters(), makeCounters());
      apiMock.mockImplementation((path: string) => {
        if (path.startsWith('/absences/counters')) return Promise.resolve(makeCounters());
        if (path.startsWith('/absences/requests'))
          return Promise.resolve({ items: [item], nextCursor: null });
        if (path === '/notifications/read-by-source') return Promise.resolve({ read: 2 });
        return Promise.resolve({});
      });
      renderDialog(client, { initialRequestId: item.absence.id });
      await waitFor(() =>
        expect(apiMock).toHaveBeenCalledWith('/notifications/read-by-source', {
          method: 'POST',
          body: { sourceType: 'absence', sourceId: item.absence.id },
        }),
      );
      await waitFor(() =>
        expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: notificationsKeys.all }),
      );
    } finally {
      Element.prototype.scrollIntoView = origScroll;
    }
  });
});
