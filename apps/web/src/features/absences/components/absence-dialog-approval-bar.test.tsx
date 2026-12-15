// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type Absence } from '@nodus/contracts';

const approveMutate = vi.hoisted(() => vi.fn());
const rejectMutate = vi.hoisted(() => vi.fn());

vi.mock('../api/absence-requests-api.js', () => ({
  useApproveAbsence: () => ({ mutate: approveMutate, isPending: false }),
  useRejectAbsence: () => ({ mutate: rejectMutate, isPending: false }),
}));

import { AbsenceDialogApprovalBar } from './absence-dialog-approval-bar.js';

/** Фабрика заявки на отсутствие для тестов панели согласования. */
function makeAbsence(overrides: Partial<Absence> = {}): Absence {
  return {
    id: 'abs-1',
    userId: 'u-1',
    type: 'vacation',
    status: 'planned',
    startDate: '2026-07-01',
    endDate: '2026-07-10',
    startTime: null,
    endTime: null,
    substitute: null,
    comment: null,
    decisionComment: null,
    decidedBy: null,
    decidedAt: null,
    createdBy: null,
    createdAt: '2026-06-15T10:00:00Z',
    updatedAt: '2026-06-15T10:00:00Z',
    canEdit: true,
    canApprove: true,
    ...overrides,
  };
}

describe('AbsenceDialogApprovalBar (#1485)', () => {
  beforeEach(() => {
    approveMutate.mockReset();
    rejectMutate.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('одобряет обычную заявку и вызывает onDone', () => {
    const onDone = vi.fn();
    render(
      <AbsenceDialogApprovalBar
        absence={makeAbsence()}
        isDirty={false}
        overlap={null}
        checkingOverlap={false}
        today="2026-06-20"
        onDone={onDone}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.absences.requests.approve }));
    expect(approveMutate).toHaveBeenCalledWith({ id: 'abs-1' });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('блокирует кнопки и показывает подсказку при isDirty', () => {
    render(
      <AbsenceDialogApprovalBar
        absence={makeAbsence()}
        isDirty
        overlap={null}
        checkingOverlap={false}
        today="2026-06-20"
        onDone={vi.fn()}
      />,
    );

    const approveBtn = screen.getByRole('button', {
      name: ui.absences.requests.approve,
    }) as HTMLButtonElement;
    const rejectBtn = screen.getByRole('button', {
      name: ui.absences.requests.reject,
    }) as HTMLButtonElement;
    expect(approveBtn.disabled).toBe(true);
    expect(rejectBtn.disabled).toBe(true);
    expect(screen.getByText(ui.absences.confirmBeforeDecisionHint)).toBeTruthy();
  });

  it('инлайн-отказ требует причину, поддерживает Escape и Enter', () => {
    const onDone = vi.fn();
    render(
      <AbsenceDialogApprovalBar
        absence={makeAbsence()}
        isDirty={false}
        overlap={null}
        checkingOverlap={false}
        today="2026-06-20"
        onDone={onDone}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.absences.requests.reject }));
    const input = screen.getByPlaceholderText(ui.absences.requests.rejectReasonPlaceholder);
    const submitBtn = screen.getByRole('button', {
      name: ui.absences.requests.rejectSubmit,
    }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // Escape закрывает режим отказа.
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByPlaceholderText(ui.absences.requests.rejectReasonPlaceholder)).toBeNull();

    // Повторное открытие и отправка по Enter.
    fireEvent.click(screen.getByRole('button', { name: ui.absences.requests.reject }));
    const input2 = screen.getByPlaceholderText(ui.absences.requests.rejectReasonPlaceholder);
    fireEvent.change(input2, { target: { value: '  Пересечение со сдачей  ' } });
    fireEvent.keyDown(input2, { key: 'Enter' });

    expect(rejectMutate).toHaveBeenCalledWith({
      id: 'abs-1',
      body: { comment: 'Пересечение со сдачей' },
    });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('для больничного поверх отпуска (ст. 171 ТК РБ) открывает выбор действия и передаёт vacationAdjust', () => {
    const onDone = vi.fn();
    const vacation = makeAbsence({ id: 'vac-1', type: 'vacation', status: 'confirmed' });
    render(
      <AbsenceDialogApprovalBar
        absence={makeAbsence({ id: 'sick-1', type: 'sick' })}
        isDirty={false}
        overlap={{ vacation, days: 3, canCut: true, canAdjust: true, others: 1 }}
        checkingOverlap={false}
        today="2026-06-20"
        onDone={onDone}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.absences.requests.approve }));
    expect(approveMutate).not.toHaveBeenCalled();
    expect(screen.getByText(ui.absences.overlapTitle)).toBeTruthy();

    // Переключаем на «Сократить отпуск» и подтверждаем.
    fireEvent.click(screen.getByRole('radio', { name: ui.absences.overlapCut }));
    fireEvent.click(screen.getByRole('button', { name: ui.absences.requests.approveConfirm }));

    expect(approveMutate).toHaveBeenCalledWith({
      id: 'sick-1',
      body: { vacationAdjust: 'cut' },
    });
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});
