// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CatalogStep,
  CustomFieldDefinition,
  ProcessType,
  TaskTemplate,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

vi.mock('../../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: vi.fn(),
}));
vi.mock('./use-all-task-templates.js', () => ({
  useAllTaskTemplates: vi.fn(),
}));
// Список подразделений — справочник оргструктуры: шагу важны только выбранные id.
vi.mock('../../../../../shared/api/departments-list.js', () => ({
  useDepartmentsList: vi.fn(),
}));

import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import {
  useDepartmentsList,
  type DepartmentOption,
} from '../../../../../shared/api/departments-list.js';
import { CreateTasksRows } from './step-create-tasks.js';
import { useAllTaskTemplates } from './use-all-task-templates.js';

/**
 * Карточка шага «Создать задачи по шаблону» (#436): шаблон, место, режим
 * «сколько» (галочки — по умолчанию подразделения из списка шага) и защита
 * от повтора пишутся в форму шага; у письма нет мест задачи — «подзадачей»
 * и «рядом, со связью».
 */

const t = ui.automation.templates;

type CreateTasks = Extract<CatalogStep, { kind: 'create_tasks' }>;

const F_USERS = '00000000-0000-4000-8000-0000000000f1';
const F_NODE = '00000000-0000-4000-8000-0000000000f2';
const F_TEXT = '00000000-0000-4000-8000-0000000000f3';
const D_AR = '00000000-0000-4000-8000-0000000000d1';
const D_KZH = '00000000-0000-4000-8000-0000000000d2';
const D_OLD = '00000000-0000-4000-8000-0000000000d3';

const DEFINITIONS = [
  { id: F_USERS, name: 'Сотрудники', type: 'user', settings: { multiple: true } },
  { id: F_NODE, name: 'Папка', type: 'node', settings: {} },
  { id: F_TEXT, name: 'Текст', type: 'text', settings: {} },
] as unknown as CustomFieldDefinition[];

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
  department(D_OLD, 'Старая ветка', false),
];

const type = (id: string, name: string, category: 'task' | 'letter'): ProcessType =>
  ({ id, name, category, archivedAt: null }) as unknown as ProcessType;

const TYPES = [type('t-1', 'Стандартный', 'task'), type('l-1', 'Входящее', 'letter')];

const TEMPLATE = {
  id: '00000000-0000-4000-8000-0000000000a1',
  typeId: 't-1',
  name: 'Поручение',
  archivedAt: null,
} as unknown as TaskTemplate;

const step = (patch: Partial<CreateTasks> = {}): CreateTasks => ({
  kind: 'create_tasks',
  id: 'step-1',
  condition: null,
  templateId: '',
  place: { kind: 'same_folder' },
  mode: { kind: 'single' },
  untilClosed: true,
  ...patch,
});

function setup(patch: { step?: Partial<CreateTasks>; category?: 'task' | 'letter' } = {}) {
  const onChange = vi.fn();
  const current = step(patch.step);
  render(
    <CreateTasksRows
      step={current}
      category={patch.category ?? 'task'}
      types={TYPES}
      readOnly={false}
      onChange={onChange}
    />,
  );
  return { onChange, current };
}

const choose = (label: string, option: string) => {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  fireEvent.click(screen.getByRole('option', { name: option }));
};

beforeEach(() => {
  vi.mocked(useCustomFieldDefinitions).mockReturnValue({ data: DEFINITIONS } as never);
  vi.mocked(useAllTaskTemplates).mockReturnValue([TEMPLATE]);
  vi.mocked(useDepartmentsList).mockReturnValue(DEPARTMENTS);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('шаг «Создать задачи по шаблону» (#436)', () => {
  it('шаблон: список — тип и шаблон, выбор пишет id шаблона', () => {
    const { onChange, current } = setup();
    choose(t.step.rowTemplate, 'Стандартный · Поручение');
    expect(onChange).toHaveBeenCalledWith({ ...current, templateId: TEMPLATE.id });
  });

  it('место: подзадачей, рядом со связью, в папке из поля — форма шага', () => {
    const { onChange, current } = setup();
    choose(t.step.rowPlace, t.step.places.subtask);
    expect(onChange).toHaveBeenCalledWith({ ...current, place: { kind: 'subtask' } });

    choose(t.step.rowPlace, t.step.places.related);
    expect(onChange).toHaveBeenCalledWith({
      ...current,
      place: { kind: 'related', relation: 'relates' },
    });

    choose(t.step.rowPlace, t.step.places.ref_field);
    expect(onChange).toHaveBeenCalledWith({
      ...current,
      place: { kind: 'ref_field', field: `cf.${F_NODE}` },
    });
  });

  it('режим: «по задаче на каждое» — подразделения с пустым списком', () => {
    const { onChange, current } = setup();
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(t.step.modes.per_value) }));
    // Список смежников настройщик заполняет ниже: по умолчанию он пуст.
    expect(onChange).toHaveBeenCalledWith({
      ...current,
      mode: { kind: 'per_value', source: { kind: 'departments', ids: [] } },
    });
  });

  it('источник галочек: подразделения и атрибут-список', () => {
    const byField = setup({
      step: { mode: { kind: 'per_value', source: { kind: 'field', field: `cf.${F_USERS}` } } },
    });
    choose(t.step.pickSource, t.step.pickDepartments);
    expect(byField.onChange).toHaveBeenCalledWith({
      ...byField.current,
      mode: { kind: 'per_value', source: { kind: 'departments', ids: [] } },
    });

    cleanup();
    const byDepartments = setup({
      step: { mode: { kind: 'per_value', source: { kind: 'departments', ids: [D_AR] } } },
    });
    choose(t.step.pickSource, 'Сотрудники');
    expect(byDepartments.onChange).toHaveBeenCalledWith({
      ...byDepartments.current,
      mode: { kind: 'per_value', source: { kind: 'field', field: `cf.${F_USERS}` } },
    });
  });

  it('список подразделений: добавление в конец и удаление из списка', () => {
    const { onChange, current } = setup({
      step: { mode: { kind: 'per_value', source: { kind: 'departments', ids: [D_AR] } } },
    });
    // В выпадающем списке — только активные подразделения, выбранных нет.
    fireEvent.click(screen.getByRole('combobox', { name: t.step.pickDepartmentsAdd }));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['КЖ']);
    fireEvent.click(screen.getByRole('option', { name: 'КЖ' }));
    expect(onChange).toHaveBeenCalledWith({
      ...current,
      mode: { kind: 'per_value', source: { kind: 'departments', ids: [D_AR, D_KZH] } },
    });

    fireEvent.click(screen.getByRole('button', { name: `${ui.common.remove} АР` }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...current,
      mode: { kind: 'per_value', source: { kind: 'departments', ids: [] } },
    });
  });

  it('«Повтор»: защита от повтора переключается в форме шага', () => {
    const { onChange, current } = setup();
    const guard = screen.getAllByRole('switch').at(-1)!;
    expect(guard.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(guard);
    expect(onChange).toHaveBeenCalledWith({ ...current, untilClosed: false });
  });

  it('письмо: мест «подзадачей» и «рядом, со связью» нет', () => {
    setup({ category: 'letter' });
    fireEvent.click(screen.getByRole('combobox', { name: t.step.rowPlace }));
    const places = screen.getAllByRole('option').map((option) => option.textContent);
    expect(places).not.toContain(t.step.places.subtask);
    expect(places).not.toContain(t.step.places.related);
    // Места задачи у письма остаются: папка записи, корень проекта, поле.
    expect(places).toEqual([
      t.step.places.same_folder,
      t.step.places.window_folder,
      t.step.places.ref_field,
      t.step.places.project_root,
    ]);
  });

  it('W1-08-8 (#1920): переключение из single (form=true) в rows/per_value сбрасывает form', () => {
    const { onChange, current } = setup({ step: { mode: { kind: 'single' }, form: true } });
    const { form: _dropped, ...withoutForm } = current;
    void _dropped;
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(t.step.modes.rows) }));
    expect(onChange).toHaveBeenCalledWith({
      ...withoutForm,
      mode: { kind: 'rows' },
    });

    fireEvent.click(screen.getByRole('radio', { name: new RegExp(t.step.modes.per_value) }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...withoutForm,
      mode: { kind: 'per_value', source: { kind: 'departments', ids: [] } },
    });
  });
});
