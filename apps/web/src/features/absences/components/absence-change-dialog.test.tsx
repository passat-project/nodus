// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Absence } from '@nodus/contracts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { AbsenceChangeDialog } from './absence-change-dialog.js';

afterEach(cleanup);

const baseAbsence = (patch: Partial<Absence> = {}): Absence => ({
  id: 'a1',
  userId: 'u1',
  type: 'day_off',
  status: 'confirmed',
  startDate: '2026-12-10',
  endDate: '2026-12-10',
  startTime: '11:00',
  endTime: '15:00',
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

describe('AbsenceChangeDialog: подтверждение переноса/растяжения (#1171)', () => {
  it('показывает «Было → Станет» со временем, убирает отчество и вызывает onConfirm/onCancel', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <AbsenceChangeDialog
        absence={baseAbsence()}
        employeeName="Воронич Алина Петровна"
        next={{
          startDate: '2026-12-10',
          endDate: '2026-12-10',
          startTime: '13:00',
          endTime: '17:00',
        }}
        today="2026-12-10"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByText(/Воронич Алина/)).toBeTruthy();
    expect(screen.queryByText(/Петровна/)).toBeNull();
    expect(screen.getByText(/11:00–15:00/)).toBeTruthy();
    expect(screen.getByText(/13:00–17:00/)).toBeTruthy();
    expect(screen.queryByText(/Время частичного дня сбросится/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Изменить' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('предупреждает о сбросе времени при растяжении однодневного отсутствия на несколько дней', () => {
    render(
      <AbsenceChangeDialog
        absence={baseAbsence()}
        employeeName=""
        next={{ startDate: '2026-12-10', endDate: '2026-12-12' }}
        today="2026-12-10"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText(/Не задано/)).toBeTruthy();
    expect(screen.getByText(/Время частичного дня сбросится/)).toBeTruthy();
  });

  it('при переносе однодневной записи на другой день сохраняет прежнее время в «Станет»', () => {
    render(
      <AbsenceChangeDialog
        absence={baseAbsence()}
        employeeName="Клемантович Денис"
        next={{ startDate: '2026-12-11', endDate: '2026-12-11' }}
        today="2026-12-10"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText(/11 декабря, 11:00–15:00/)).toBeTruthy();
  });
});
