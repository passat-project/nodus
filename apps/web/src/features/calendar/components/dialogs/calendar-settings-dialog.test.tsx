// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Permission, buildBelarusPresetYear, ui } from '@nodus/contracts';

import { useAuthStore } from '../../../../shared/auth-store.js';
import * as calendarApi from '../../../../shared/calendar/calendar-api.js';
import { CalendarSettingsDialog } from './calendar-settings-dialog.js';

vi.mock('../../../../shared/calendar/calendar-api.js', async () => {
  const actual = await vi.importActual<typeof calendarApi>(
    '../../../../shared/calendar/calendar-api.js',
  );
  return {
    ...actual,
    useWorkCalendarYear: vi.fn(),
    useSaveWorkCalendarYear: vi.fn(),
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderDialog(canEdit: boolean, year = 2026) {
  useAuthStore.setState({
    user: {
      id: 'u-1',
      email: 'admin@nodus.by',
      displayName: 'Тест Пользователь',
      roles: [],
      permissions: canEdit ? [Permission.CALENDAR_MANAGE_ALL] : [],
      featureFlags: { calendar: true },
    } as never,
  });

  const days = buildBelarusPresetYear(year);
  const mutate = vi.fn();
  vi.mocked(calendarApi.useWorkCalendarYear).mockReturnValue({
    data: days,
    days,
    map: new Map(days.map((d) => [d.date, d])),
    isPending: false,
    isError: false,
    dataUpdatedAt: 1,
    refetch: vi.fn(),
  } as never);
  vi.mocked(calendarApi.useSaveWorkCalendarYear).mockReturnValue({
    mutate,
    isPending: false,
  } as never);

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <CalendarSettingsDialog open initialYear={year} onClose={onClose} />
    </QueryClientProvider>,
  );
  return { mutate, onClose };
}

describe('CalendarSettingsDialog (#2061)', () => {
  it('для администратора открывает список праздников и пар переносов, позволяет переключаться в сетку года', () => {
    renderDialog(true, 2026);
    expect(screen.getByText(ui.calendar.workCalendar.dialogTitle)).toBeTruthy();
    expect(screen.getByText(ui.calendar.workCalendar.holidaysTitle)).toBeTruthy();
    expect(screen.getByText(ui.calendar.workCalendar.transfersTitle)).toBeTruthy();
    expect(document.querySelectorAll('[data-wc-holiday-row]').length).toBe(10);
    expect(document.querySelectorAll('[data-wc-transfer-row]').length).toBe(1);

    fireEvent.click(screen.getByRole('tab', { name: ui.calendar.workCalendar.viewYearGrid }));
    expect(document.querySelector('[data-work-calendar-year-grid]')).toBeTruthy();
    expect(
      document.querySelector('[data-wc-day="2026-04-20"]')?.getAttribute('data-wc-state'),
    ).toBe('holiday');
    expect(
      document.querySelector('[data-wc-day="2026-04-25"]')?.getAttribute('data-wc-state'),
    ).toBe('workday');
  });

  it('для обычного сотрудника без права редактирования открывается read-only в режиме сетки года без кнопки сохранения', () => {
    renderDialog(false, 2026);
    expect(document.querySelector('[data-work-calendar-year-grid]')).toBeTruthy();
    expect(document.querySelector('[data-wc-save-btn]')).toBeNull();
    expect(document.querySelector('[data-wc-add-holiday]')).toBeNull();
  });
});
