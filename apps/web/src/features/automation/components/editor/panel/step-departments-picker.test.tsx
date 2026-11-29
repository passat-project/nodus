// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

// Справочник оргструктуры — отдельный запрос: пикеру важны только id и подписи.
vi.mock('../../../../../shared/api/departments-list.js', () => ({
  useDepartmentsList: vi.fn(),
}));

import {
  useDepartmentsList,
  type DepartmentOption,
} from '../../../../../shared/api/departments-list.js';
import { StepDepartmentsPicker } from './step-departments-picker.js';

/**
 * «Какие подразделения» шага создания задач (#436): смежники этой работы
 * перечислены в шаге — в окне кнопки будут только они (не вся оргструктура).
 */

const t = ui.automation.templates.step;

const D_AR = '00000000-0000-4000-8000-0000000000d1';
const D_KZH = '00000000-0000-4000-8000-0000000000d2';
const D_VK = '00000000-0000-4000-8000-0000000000d3';
const D_OLD = '00000000-0000-4000-8000-0000000000d4';

const department = (id: string, name: string, isActive = true): DepartmentOption => ({
  id,
  name,
  depth: 1,
  isActive,
  headId: null,
  deputyIds: [],
});

const DEPARTMENTS = [
  department(D_AR, 'АР'),
  department(D_KZH, 'КЖ'),
  department(D_VK, 'ВК'),
  department(D_OLD, 'Старая ветка', false),
];

function setup(ids: readonly string[], readOnly = false) {
  const onChange = vi.fn();
  render(<StepDepartmentsPicker ids={ids} readOnly={readOnly} onChange={onChange} />);
  return { onChange };
}

const options = () => screen.getAllByRole('option').map((option) => option.textContent ?? '');

beforeEach(() => {
  vi.mocked(useDepartmentsList).mockReturnValue(DEPARTMENTS);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('StepDepartmentsPicker (#436)', () => {
  it('выбранные подразделения — подписями в порядке списка шага', () => {
    setup([D_VK, D_AR]);
    const chips = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect(chips).toEqual(['ВК', 'АР']);
    expect(screen.getByRole('button', { name: `${ui.common.remove} ВК` })).toBeTruthy();
  });

  it('добавление: в списке только активные и ещё не выбранные, новое — в конец', () => {
    const { onChange } = setup([D_AR]);
    fireEvent.click(screen.getByRole('combobox', { name: t.pickDepartmentsAdd }));
    // «Старая ветка» неактивна, АР уже выбран — остаются смежники.
    expect(options()).toEqual(['КЖ', 'ВК']);
    fireEvent.click(screen.getByRole('option', { name: 'КЖ' }));
    expect(onChange).toHaveBeenCalledWith([D_AR, D_KZH]);
  });

  it('удаление: подразделение убирается из списка шага', () => {
    const { onChange } = setup([D_AR, D_KZH]);
    fireEvent.click(screen.getByRole('button', { name: `${ui.common.remove} АР` }));
    expect(onChange).toHaveBeenCalledWith([D_KZH]);
  });

  it('только чтение: подписи остаются, добавления и удаления нет', () => {
    setup([D_AR], true);
    expect(screen.getByRole('listitem').textContent).toBe('АР');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(t.pickDepartmentsHint)).toBeTruthy();
  });
});
