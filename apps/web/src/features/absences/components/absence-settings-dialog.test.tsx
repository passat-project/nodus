// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ABSENCE_SETTINGS, ui, type AbsenceSettings } from '@nodus/contracts';

const apiMock = vi.hoisted(() => vi.fn());
const toastSuccessMock = vi.hoisted(() => vi.fn());
const toastApiErrorMock = vi.hoisted(() => vi.fn());

vi.mock('../../../shared/api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

vi.mock('sonner', () => ({
  toast: { success: (...args: unknown[]) => toastSuccessMock(...args) },
}));

vi.mock('../../../shared/api/error-toast.js', () => ({
  toastApiError: (...args: unknown[]) => toastApiErrorMock(...args),
}));

import { AbsenceSettingsDialog } from './absence-settings-dialog.js';

/** Обёртка с чистым `QueryClient` без ретраев для детерминированного теста. */
function renderWithClient(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

describe('AbsenceSettingsDialog и absence-settings-api (#1485)', () => {
  beforeEach(() => {
    apiMock.mockReset();
    toastSuccessMock.mockReset();
    toastApiErrorMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('загружает настройки, валидирует поля и сохраняет изменения с закрытием окна', async () => {
    const initial: AbsenceSettings = {
      ...structuredClone(DEFAULT_ABSENCE_SETTINGS),
      updatedAt: null,
    };
    const updated: AbsenceSettings = {
      notifyEmployee: false,
      rules: {
        ...initial.rules,
        vacation: { reminderDays: 20, urgentWorkdays: 4 },
        sick: { reminderDays: null, urgentWorkdays: 2 },
      },
      updatedAt: '2026-06-20T10:00:00Z',
    };
    apiMock.mockResolvedValueOnce(initial).mockResolvedValueOnce(updated);

    const onClose = vi.fn();
    renderWithClient(<AbsenceSettingsDialog open onClose={onClose} />);

    // После загрузки отображается заголовок и все плановые типы.
    await waitFor(() => expect(screen.getByText(ui.absences.types.vacation)).toBeTruthy());

    const saveBtn = screen.getByRole('button', { name: ui.common.save }) as HTMLButtonElement;
    // Без правок кнопка «Сохранить» заблокирована.
    expect(saveBtn.disabled).toBe(true);

    // Переключаем глобальный тумблер уведомления сотрудника.
    const notifySwitch = screen.getByRole('switch', {
      name: ui.absences.settings.notifyEmployeeLabel,
    });
    fireEvent.click(notifySwitch);
    expect(saveBtn.disabled).toBe(false);

    // Меняем число дней напоминания и порог срочности у отпуска.
    const vacationReminderInput = screen.getByRole('spinbutton', {
      name: `${ui.absences.types.vacation}: ${ui.absences.settings.colReminder}`,
    });
    fireEvent.change(vacationReminderInput, { target: { value: '0' } });
    // Недопустимое значение 0 блокирует сохранение.
    expect(saveBtn.disabled).toBe(true);

    fireEvent.change(vacationReminderInput, { target: { value: '20' } });
    const vacationUrgentInput = screen.getByRole('spinbutton', {
      name: `${ui.absences.types.vacation}: ${ui.absences.settings.colUrgent}`,
    });
    fireEvent.change(vacationUrgentInput, { target: { value: '4' } });

    // Включаем и затем отключаем напоминание у больничного.
    const sickSwitch = screen.getByRole('switch', {
      name: `${ui.absences.types.sick}: ${ui.absences.settings.colReminder}`,
    });
    fireEvent.click(sickSwitch);
    fireEvent.click(sickSwitch);

    expect(saveBtn.disabled).toBe(false);
    fireEvent.click(saveBtn);

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(apiMock).toHaveBeenNthCalledWith(
      2,
      '/absences/settings',
      expect.objectContaining({ method: 'PATCH' }),
    );
    expect(toastSuccessMock).toHaveBeenCalledWith(ui.absences.toastSettingsSaved);
  });

  it('показывает состояние ошибки загрузки и повторяет запрос по кнопке', async () => {
    apiMock
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ ...structuredClone(DEFAULT_ABSENCE_SETTINGS), updatedAt: null });

    renderWithClient(<AbsenceSettingsDialog open onClose={vi.fn()} />);

    await waitFor(() => expect(screen.getByText(ui.absences.settings.loadError)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: ui.absences.requests.retry }));
    await waitFor(() => expect(screen.getByText(ui.absences.types.vacation)).toBeTruthy());
  });

  it('показывает ошибку сохранения через toastApiError и не закрывает окно', async () => {
    apiMock
      .mockResolvedValueOnce({ ...structuredClone(DEFAULT_ABSENCE_SETTINGS), updatedAt: null })
      .mockRejectedValueOnce(new Error('forbidden'));

    const onClose = vi.fn();
    renderWithClient(<AbsenceSettingsDialog open onClose={onClose} />);
    await waitFor(() => expect(screen.getByText(ui.absences.types.vacation)).toBeTruthy());

    fireEvent.click(screen.getByRole('switch', { name: ui.absences.settings.notifyEmployeeLabel }));
    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));

    await waitFor(() => expect(toastApiErrorMock).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
  });
});
