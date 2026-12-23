// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AbsenceType } from '@nodus/contracts';

import { absenceFormItems } from './absence-form-items.js';
import type { AbsenceFormState } from '../lib/absence-form.js';

afterEach(cleanup);

/** Пробник проверяет, что переключение типа при редактировании `planned`-заявки не залипает в `confirmed` (W9-22). */
function PlannedTypeSwitchProbe() {
  const [form, setForm] = useState<AbsenceFormState>({
    userId: 'u1',
    type: 'vacation',
    status: 'planned',
    startDate: '2026-12-10',
    endDate: '2026-12-12',
    openEnd: false,
    startTime: '',
    endTime: '',
    substituteId: null,
    comment: '',
    vacationAdjust: null,
  });
  const items = absenceFormItems({
    form,
    setForm,
    person: { displayName: 'Анна Петрова', avatarUrl: null },
    substitute: null,
    choices: [
      {
        id: 'u1',
        displayName: 'Анна Петрова',
        avatarUrl: null,
        status: 'active',
        positionName: null,
        departmentName: null,
        email: 'a@b.by',
        managerId: null,
        departmentId: null,
        positionId: null,
      },
    ],
    types: ['vacation', 'absenteeism', 'sick'] as AbsenceType[],
    dayCount: 3,
    canCreateConfirmed: true,
    isEditing: true,
    isEditingPlanned: true,
    onPickEmployee: () => undefined,
  });
  const typeItem = items.find((item) => item.id === 'type');
  return (
    <div>
      <output data-testid="form-status">{form.status}</output>
      {typeItem?.node}
    </div>
  );
}

describe('absenceFormItems (W9-22)', () => {
  it('переключение planned-заявки на absenteeism и обратно на vacation возвращает status=planned', () => {
    render(<PlannedTypeSwitchProbe />);
    expect(screen.getByTestId('form-status').textContent).toBe('planned');

    // Переключаем причину на «Прогул» (restricted → confirmed), затем обратно на «Отпуск».
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(screen.getByRole('option', { name: /Прогул/ }));
    expect(screen.getByTestId('form-status').textContent).toBe('confirmed');

    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(screen.getByRole('option', { name: /Трудовой отпуск/ }));
    expect(screen.getByTestId('form-status').textContent).toBe('planned');
  });
});
