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

import { absencesKeys } from '../../../shared/absences/absences-keys.js';
import { AbsenceSettingsDialog } from './absence-settings-dialog.js';

/** Обёртка с чистым `QueryClient` без ретраев для детерминированного теста. */
function renderWithClient(node: ReactNode, client?: QueryClient) {
  const queryClient =
    client ??
    new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
  return {
    client: queryClient,
    ...render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>),
  };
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

  it('обновляет stale-кэш после фонового рефетча, пока пользователь не трогал поля (W9-19)', async () => {
    const stale: AbsenceSettings = {
      ...structuredClone(DEFAULT_ABSENCE_SETTINGS),
      notifyEmployee: true,
      rules: {
        ...structuredClone(DEFAULT_ABSENCE_SETTINGS.rules),
        vacation: { reminderDays: 14, urgentWorkdays: 3 },
      },
      updatedAt: '2026-06-01T10:00:00Z',
    };
    const fresh: AbsenceSettings = {
      ...structuredClone(stale),
      notifyEmployee: false,
      rules: {
        ...stale.rules,
        vacation: { reminderDays: 21, urgentWorkdays: 5 },
      },
      updatedAt: '2026-06-02T10:00:00Z',
    };
    let resolveFresh!: (data: AbsenceSettings) => void;
    apiMock.mockImplementationOnce(
      () =>
        new Promise<AbsenceSettings>((resolve) => {
          resolveFresh = resolve;
        }),
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    // Кладём устаревший кэш (старше staleTime), чтобы при открытии сработал фоновый refetch.
    client.setQueryData(absencesKeys.settings(), stale, { updatedAt: Date.now() - 120_000 });

    renderWithClient(<AbsenceSettingsDialog open onClose={vi.fn()} />, client);

    const vacationInput = screen.getByRole('spinbutton', {
      name: `${ui.absences.types.vacation}: ${ui.absences.settings.colReminder}`,
    }) as HTMLInputElement;
    const notifySwitch = screen.getByRole('switch', {
      name: ui.absences.settings.notifyEmployeeLabel,
    });
    expect(vacationInput.value).toBe('14');
    expect(notifySwitch.getAttribute('aria-checked')).toBe('true');

    resolveFresh(fresh);

    await waitFor(() => expect(vacationInput.value).toBe('21'));
    expect(notifySwitch.getAttribute('aria-checked')).toBe('false');
    expect(
      (screen.getByRole('button', { name: ui.common.save }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('не затирает пользовательский ввод при фоновом рефетче настроек (W9-19)', async () => {
    const stale: AbsenceSettings = {
      ...structuredClone(DEFAULT_ABSENCE_SETTINGS),
      rules: {
        ...structuredClone(DEFAULT_ABSENCE_SETTINGS.rules),
        vacation: { reminderDays: 14, urgentWorkdays: 3 },
      },
      updatedAt: '2026-06-01T10:00:00Z',
    };
    const fresh: AbsenceSettings = {
      ...structuredClone(stale),
      rules: {
        ...stale.rules,
        vacation: { reminderDays: 30, urgentWorkdays: 5 },
      },
      updatedAt: '2026-06-02T10:00:00Z',
    };
    let resolveFresh!: (data: AbsenceSettings) => void;
    apiMock.mockImplementationOnce(
      () =>
        new Promise<AbsenceSettings>((resolve) => {
          resolveFresh = resolve;
        }),
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    client.setQueryData(absencesKeys.settings(), stale, { updatedAt: Date.now() - 120_000 });

    renderWithClient(<AbsenceSettingsDialog open onClose={vi.fn()} />, client);

    const vacationInput = screen.getByRole('spinbutton', {
      name: `${ui.absences.types.vacation}: ${ui.absences.settings.colReminder}`,
    }) as HTMLInputElement;
    fireEvent.change(vacationInput, { target: { value: '18' } });
    expect(vacationInput.value).toBe('18');

    resolveFresh(fresh);

    // Ждём завершения рефетча: кэш обновился, но поле сохранило ввод пользователя.
    await waitFor(() => expect(client.getQueryData(absencesKeys.settings())).toEqual(fresh));
    expect(vacationInput.value).toBe('18');
    expect(
      (screen.getByRole('button', { name: ui.common.save }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it('сбрасывает черновик и подтягивает серверные данные после закрытия и повторного открытия (W9-19)', async () => {
    const initial: AbsenceSettings = {
      ...structuredClone(DEFAULT_ABSENCE_SETTINGS),
      rules: {
        ...structuredClone(DEFAULT_ABSENCE_SETTINGS.rules),
        vacation: { reminderDays: 14, urgentWorkdays: 3 },
      },
      updatedAt: '2026-06-01T10:00:00Z',
    };
    apiMock.mockResolvedValue(initial);

    const onClose = vi.fn();
    const { client, rerender } = renderWithClient(<AbsenceSettingsDialog open onClose={onClose} />);
    await waitFor(() => expect(screen.getByText(ui.absences.types.vacation)).toBeTruthy());

    const vacationInput = screen.getByRole('spinbutton', {
      name: `${ui.absences.types.vacation}: ${ui.absences.settings.colReminder}`,
    }) as HTMLInputElement;
    fireEvent.change(vacationInput, { target: { value: '25' } });
    expect(vacationInput.value).toBe('25');

    // Закрываем и снова открываем диалог: несохранённый ввод должен сброситься к серверному значению.
    rerender(
      <QueryClientProvider client={client}>
        <AbsenceSettingsDialog open={false} onClose={onClose} />
      </QueryClientProvider>,
    );
    rerender(
      <QueryClientProvider client={client}>
        <AbsenceSettingsDialog open onClose={onClose} />
      </QueryClientProvider>,
    );

    const reopenedInput = (await screen.findByRole('spinbutton', {
      name: `${ui.absences.types.vacation}: ${ui.absences.settings.colReminder}`,
    })) as HTMLInputElement;
    await waitFor(() => expect(reopenedInput.value).toBe('14'));
    expect(
      (screen.getByRole('button', { name: ui.common.save }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
