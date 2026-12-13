// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ui, type ReportShareRule } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  sharesResult: { data: { rules: [] as ReportShareRule[] } },
  rolesResult: { data: [{ id: 'role-1', name: 'ГИП', permissions: [] }] },
  departments: [
    { id: 'dept-1', name: 'Отдел ОВ', depth: 0, isActive: true, headId: null, deputyIds: [] },
  ],
  usersResult: {
    data: { items: [{ id: 'user-1', displayName: 'Иванов Иван', status: 'active' }] },
  },
  mutateAsync: vi.fn(),
  isPending: false,
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
    error: (...args: unknown[]) => mocks.toastError(...args),
  },
}));

vi.mock('../api/reports-queries.js', () => ({
  useReportShares: () => mocks.sharesResult,
  useUpdateReportShares: () => ({
    mutateAsync: mocks.mutateAsync,
    isPending: mocks.isPending,
  }),
}));

vi.mock('../../../shared/api/roles.js', () => ({
  useRoles: () => mocks.rolesResult,
}));

vi.mock('../../../shared/api/departments-list.js', () => ({
  useDepartmentsList: () => mocks.departments,
}));

vi.mock('../../../shared/api/users-list.js', () => ({
  useActiveUsersList: () => mocks.usersResult,
}));

import { ReportShareDialog } from './report-share-dialog.js';

beforeAll(() => {
  if (typeof Element !== 'undefined') {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.scrollIntoView = () => {};
  }
});

afterEach(() => {
  cleanup();
  mocks.sharesResult = { data: { rules: [] } };
  mocks.isPending = false;
  mocks.mutateAsync.mockReset();
  mocks.toastSuccess.mockReset();
  mocks.toastError.mockReset();
});

/** Тесты диалога управления доступом к отчёту (`ReportShareDialog`). */
describe('ReportShareDialog', () => {
  it('ничего не рендерит при reportId === null', () => {
    const { container } = render(
      <ReportShareDialog reportId={null} reportTitle="Отчёт" onClose={vi.fn()} />,
    );
    expect(container.innerHTML).toBe('');
  });

  it('показывает существующие правила с subjectLabel и пустое состояние без правил', () => {
    const { rerender } = render(
      <ReportShareDialog reportId="r-1" reportTitle="Сводка" onClose={vi.fn()} />,
    );
    expect(screen.getByText(ui.reports.dialogs.shareEmpty)).toBeTruthy();

    mocks.sharesResult = {
      data: {
        rules: [
          {
            subjectKind: 'role',
            subjectId: 'role-1',
            level: 'view',
            subjectLabel: 'Главный инженер',
          },
          { subjectKind: 'department', subjectId: 'dept-1', level: 'edit' },
        ],
      },
    };
    rerender(<ReportShareDialog reportId="r-2" reportTitle="Сводка 2" onClose={vi.fn()} />);

    expect(
      screen.getByText(`${ui.reports.dialogs.shareSubjectRole}: Главный инженер`),
    ).toBeTruthy();
    expect(screen.getByText(`${ui.reports.dialogs.shareSubjectDepartment}: Отдел ОВ`)).toBeTruthy();
  });

  it('добавляет правило для всей компании, меняет уровень, удаляет правило и сохраняет', async () => {
    const onClose = vi.fn();
    mocks.sharesResult = {
      data: {
        rules: [
          { subjectKind: 'user', subjectId: 'user-1', level: 'view', subjectLabel: 'Иванов Иван' },
        ],
      },
    };
    mocks.mutateAsync.mockResolvedValue({ rules: [] });

    render(<ReportShareDialog reportId="r-1" reportTitle="Отчёт по объекту" onClose={onClose} />);

    // Добавляем правило для всей компании (выбрано по умолчанию)
    fireEvent.click(screen.getByRole('button', { name: ui.reports.dialogs.shareAddRule }));
    expect(screen.getAllByText(ui.reports.dialogs.shareSubjectAll).length).toBeGreaterThanOrEqual(
      2,
    );

    // Меняем уровень у первого правила (2 селекта сверху + 2 правила)
    const comboboxes = screen.getAllByRole('combobox');
    fireEvent.click(comboboxes[2]!);
    fireEvent.click(screen.getByRole('option', { name: ui.reports.dialogs.shareLevelEdit }));

    // Удаляем правило пользователя (первое в списке)
    const removeButtons = screen.getAllByRole('button', { name: ui.reports.aria.removeRule });
    fireEvent.click(removeButtons[0]!);
    expect(screen.queryByText(`${ui.reports.dialogs.shareSubjectUser}: Иванов Иван`)).toBeNull();

    // Сохраняем: в payload попадает только оставшееся правило без subjectLabel
    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.save }));

    await waitFor(() => {
      expect(mocks.mutateAsync).toHaveBeenCalledWith({
        id: 'r-1',
        body: { rules: [{ subjectKind: 'all', subjectId: null, level: 'view' }] },
      });
      expect(mocks.toastSuccess).toHaveBeenCalledWith(ui.reports.dialogs.shareSavedToast);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('показывает тост ошибки при сбое сохранения и не закрывает диалог', async () => {
    const onClose = vi.fn();
    mocks.mutateAsync.mockRejectedValue(new Error('network error'));

    render(<ReportShareDialog reportId="r-1" reportTitle="Отчёт" onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.save }));

    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith(ui.reports.labels.saveErrorToast);
    });
    expect(onClose).not.toHaveBeenCalled();
  });
});
