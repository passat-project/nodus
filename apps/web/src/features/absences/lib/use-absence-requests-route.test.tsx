// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AbsenceRequestItem } from '@nodus/contracts';

const navigateMock = vi.hoisted(() => vi.fn());

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
}));

import { useAbsenceRequestsRoute } from './use-absence-requests-route.js';

/** Фабрика элемента заявки для тестов маршрутизации окна «Заявки». */
function makeRequestItem(overrides: Partial<AbsenceRequestItem> = {}): AbsenceRequestItem {
  return {
    absence: {
      id: 'abs-42',
      userId: 'u-emp',
      type: 'vacation',
      status: 'rejected',
      startDate: '2026-07-10',
      endDate: '2026-07-20',
      startTime: null,
      endTime: null,
      substitute: { id: 'u-sub', displayName: 'Зам', avatarUrl: null },
      comment: 'Семейные планы',
      decisionComment: 'Сдвинуть на август',
      decidedBy: { id: 'u-hr', displayName: 'Кадровик', avatarUrl: null },
      decidedAt: '2026-06-20T10:00:00Z',
      createdBy: null,
      createdAt: '2026-06-18T10:00:00Z',
      updatedAt: '2026-06-20T10:00:00Z',
      canEdit: true,
      canApprove: false,
    },
    employee: { id: 'u-emp', displayName: 'Сотрудник', avatarUrl: null },
    departmentId: 'dep-2',
    departmentName: 'Конструкторы',
    urgency: 'soon',
    daysUntilStart: 20,
    unread: true,
    departmentOverlapCount: 1,
    overlappingVacations: [],
    ...overrides,
  };
}

describe('useAbsenceRequestsRoute (#1485)', () => {
  beforeEach(() => {
    navigateMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('открывает окно из deep-link ?requests=inbox&requestId=... и очищает query при закрытии', () => {
    const toolbar = { filters: {}, setFilter: vi.fn() };
    const setView = vi.fn();
    const setDialog = vi.fn();

    const { result } = renderHook(() =>
      useAbsenceRequestsRoute({
        search: { view: 'absences', requests: 'inbox', requestId: 'abs-42' },
        toolbar: toolbar as never,
        groups: [],
        setView,
        setDialog,
      }),
    );

    expect(result.current.requestsDialog).toEqual({
      open: true,
      tab: 'inbox',
      requestId: 'abs-42',
    });

    act(() => result.current.closeRequestsDialog());
    expect(result.current.requestsDialog).toEqual({ open: false });
    expect(navigateMock).toHaveBeenCalledTimes(1);

    // Проверяем функцию преобразования search: удаляет requests и requestId, сохраняя view.
    const navArg = navigateMock.mock.calls[0]?.[0] as {
      search: (prev: Record<string, unknown>) => Record<string, unknown>;
    };
    expect(navArg.search({ view: 'absences', requests: 'inbox', requestId: 'abs-42' })).toEqual({
      view: 'absences',
    });
  });

  it('открывает окно вручную, переключает график на отдел и дату, скроллит к строке и готовит переподачу', () => {
    const rowEl = document.createElement('div');
    rowEl.setAttribute('data-absence-row', 'u-emp');
    rowEl.scrollIntoView = vi.fn();
    document.body.appendChild(rowEl);

    const toolbar = { filters: { department: 'dep-1' }, setFilter: vi.fn() };
    const setView = vi.fn();
    const setDialog = vi.fn();

    const { result } = renderHook(() =>
      useAbsenceRequestsRoute({
        search: { view: 'absences' },
        toolbar: toolbar as never,
        groups: [],
        setView,
        setDialog,
      }),
    );

    act(() => result.current.openRequestsDialog());
    expect(result.current.requestsDialog).toEqual({ open: true });

    // Закрытие без query-параметров не вызывает navigate.
    act(() => result.current.closeRequestsDialog());
    expect(navigateMock).not.toHaveBeenCalled();

    const item = makeRequestItem();
    act(() => result.current.handleGoToTimeline(item));
    expect(toolbar.setFilter).toHaveBeenCalledWith('department', 'dep-2');
    expect(setView).toHaveBeenCalledWith(
      { anchor: '2026-07-10', plan: false, scale: 'month' },
      { clearRequests: true },
    );
    expect(rowEl.scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });

    act(() => result.current.handleResubmit(item.absence));
    expect(setDialog).toHaveBeenCalledWith({
      kind: 'create',
      prefill: {
        userId: 'u-emp',
        type: 'vacation',
        status: 'planned',
        startDate: '2026-07-10',
        endDate: '2026-07-20',
        startTime: undefined,
        endTime: undefined,
        substituteId: 'u-sub',
        comment: 'Семейные планы',
      },
    });
  });
});
