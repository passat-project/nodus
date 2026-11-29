// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { AbsencesDepartmentMenu } from './absences-department-menu.js';

const departments = [
  { id: 'd1', name: 'BIM-технологии', depth: 0, parentId: null, headId: null, deputyIds: [] },
  { id: 'd2', name: 'Проектный институт', depth: 1, parentId: 'd1', headId: null, deputyIds: [] },
] as never;

afterEach(cleanup);

describe('подразделение в шапке графика (#1097)', () => {
  it('по умолчанию — вся компания, выбор отдела отдаёт id', () => {
    const onChange = vi.fn();
    render(<AbsencesDepartmentMenu departments={departments} value={null} onChange={onChange} />);
    fireEvent.click(
      screen.getByRole('button', { name: /Подразделение: Все сотрудники|Подразделение/ }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'BIM-технологии' }));
    expect(onChange).toHaveBeenCalledWith('d1');
  });

  it('«Все подразделения» сбрасывает фильтр, выбранный отдел назван на кнопке', () => {
    const onChange = vi.fn();
    render(<AbsencesDepartmentMenu departments={departments} value="d2" onChange={onChange} />);
    expect(screen.getByText('Проектный институт')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Подразделение: Проектный институт/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Все подразделения' }));
    expect(onChange).toHaveBeenCalledWith(null);
  });
});
