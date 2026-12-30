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
    workCalendarYearOptions: vi.fn((y: number) => ({
      queryKey: ['calendar', 'work-calendar', 'year', y],
      queryFn: async () => buildBelarusPresetYear(y),
    })),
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

  const mutate = vi.fn();
  vi.mocked(calendarApi.useWorkCalendarYear).mockImplementation((y: number) => {
    const days = buildBelarusPresetYear(y);
    return {
      data: days,
      days,
      map: new Map(days.map((d) => [d.date, d])),
      isPending: false,
      isError: false,
      isPlaceholderData: false,
      dataUpdatedAt: y,
      refetch: vi.fn(),
    } as never;
  });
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

  it('при переключении года не показывает ложную ошибку валидации и надпись «Есть несохранённые изменения» даже при placeholderData прошлого года', () => {
    useAuthStore.setState({
      user: {
        id: 'u-1',
        email: 'admin@nodus.by',
        displayName: 'Админ',
        roles: [],
        permissions: [Permission.CALENDAR_MANAGE_ALL],
        featureFlags: { calendar: true },
      } as never,
    });
    const days2026 = buildBelarusPresetYear(2026);
    const days2027 = buildBelarusPresetYear(2027);
    let placeholder2027 = true;
    vi.mocked(calendarApi.useWorkCalendarYear).mockImplementation((y: number) => {
      const data = y === 2026 ? days2026 : placeholder2027 ? days2026 : days2027;
      return {
        data,
        days: data,
        map: new Map(data.map((d) => [d.date, d])),
        isPending: false,
        isError: false,
        isPlaceholderData: y === 2027 && placeholder2027,
        dataUpdatedAt: y === 2026 ? 1 : placeholder2027 ? 1 : 2,
        refetch: vi.fn(),
      } as never;
    });
    vi.mocked(calendarApi.useSaveWorkCalendarYear).mockReturnValue({
      mutate: vi.fn(),
      isPending: false,
    } as never);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <CalendarSettingsDialog open initialYear={2026} onClose={vi.fn()} />
      </QueryClientProvider>,
    );

    // Перещёлкиваем 2026 → 2027 пока в query ещё placeholder от 2026 года.
    fireEvent.click(screen.getByRole('button', { name: ui.calendar.workCalendar.nextYear }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(ui.calendar.workCalendar.unsavedHint)).toBeNull();

    // Пришли свежие данные 2027 года — тоже без ложных ошибок и без isDirty.
    placeholder2027 = false;
    rerender(
      <QueryClientProvider client={client}>
        <CalendarSettingsDialog open initialYear={2026} onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(ui.calendar.workCalendar.unsavedHint)).toBeNull();
  });

  it('позволяет добавлять/удалять строки, сохранять изменения и запрашивает подтверждение при смене года с несохранёнными правками', () => {
    const { mutate } = renderDialog(true, 2026);
    fireEvent.click(document.querySelector('[data-wc-add-holiday]')!);
    expect(screen.getByText(ui.calendar.workCalendar.unsavedHint)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(
      ui.calendar.workCalendar.validationDateRequired,
    );

    // Попытка сменить год при несохранённых правках открывает подтверждение сброса.
    fireEvent.click(screen.getByRole('button', { name: ui.calendar.workCalendar.nextYear }));
    const discardBtn = screen.getByRole('button', { name: /без сохранения/i });
    expect(discardBtn).toBeTruthy();
    fireEvent.click(discardBtn);
    expect(document.querySelector('[data-work-calendar-year]')?.textContent).toBe('2027');

    // Удаление строки делает форму dirty и разрешает сохранение.
    const removeButtons = screen.getAllByRole('button', {
      name: ui.calendar.workCalendar.removeRow,
    });
    fireEvent.click(removeButtons[0]!);
    const saveBtn = document.querySelector('[data-wc-save-btn]') as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);
    fireEvent.click(saveBtn);
    expect(mutate).toHaveBeenCalledTimes(1);
  });
});
