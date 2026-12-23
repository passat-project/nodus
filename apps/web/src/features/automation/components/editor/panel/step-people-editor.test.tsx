// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { StepPeople } from '@nodus/contracts';
import { customFieldKey, ui } from '@nodus/contracts';

const USER_FIELD = '00000000-0000-4000-8000-0000000000f1';
const OTHER_FIELD = '00000000-0000-4000-8000-0000000000f3';
const TEXT_FIELD = '00000000-0000-4000-8000-0000000000f2';
const field = customFieldKey(USER_FIELD);

const state = vi.hoisted(() => ({
  definitions: [] as { id: string; name: string; type: string }[],
}));
vi.mock('../../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: state.definitions }),
}));
vi.mock('../../../../../shared/ui/people-field.js', () => ({
  PeopleField: ({
    ariaLabel,
    selectedIds,
    onToggle,
  }: {
    ariaLabel: string;
    selectedIds: readonly string[];
    onToggle: (id: string) => void;
  }) => (
    <button
      type="button"
      aria-label={`people:${ariaLabel}`}
      data-selected={selectedIds.join(',')}
      // Клик по выбранному снимает его, по пустому — выбирает: как PeoplePicker.
      onClick={() => onToggle(selectedIds[0] ?? 'u1')}
    />
  ),
}));

import { StepPeopleEditor } from './step-people-editor.js';

/** Откуда шаг берёт людей (#634): вид источника и его параметр одной строкой. */

const s = ui.automation.steps;

const USER_FIELDS = [
  { id: USER_FIELD, name: 'Ответственный', type: 'user', settings: {} },
  { id: OTHER_FIELD, name: 'Согласующий', type: 'user', settings: { multiple: true } },
  { id: TEXT_FIELD, name: 'Тема', type: 'text', settings: {} },
];

function renderPeople(
  value: StepPeople | null,
  options: { allowNone?: boolean; category?: 'task' | 'letter'; readOnly?: boolean } = {},
) {
  const calls: (StepPeople | null)[] = [];
  render(
    <StepPeopleEditor
      value={value}
      readOnly={options.readOnly ?? false}
      allowNone={options.allowNone}
      ariaLabel={s.rowRecipients}
      category={options.category}
      onChange={(next) => calls.push(next)}
    />,
  );
  return { calls };
}

const choose = (label: string, option: string) => {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  fireEvent.click(screen.getByRole('option', { name: option }));
};

/** Пункты открытого списка: меню закрывается (Radix прячет остальную
 *  страницу от дерева доступности, пока оно открыто). */
const optionsOf = (label: string) => {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  const names = screen.getAllByRole('option').map((option) => option.textContent);
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  return names;
};

beforeEach(() => {
  state.definitions = USER_FIELDS;
});
afterEach(cleanup);

describe('источник людей шага (#634)', () => {
  it('«Не менять» и выбор вида пишут формулу источника', () => {
    const { calls } = renderPeople({ kind: 'record', role: 'assignee' }, { allowNone: true });

    expect(screen.getByRole('combobox', { name: s.rowRecipients }).textContent).toBe(
      s.peopleKinds.record,
    );
    choose(s.rowRecipients, s.peopleNone);
    expect(calls.at(-1)).toBeNull();

    choose(s.rowRecipients, s.peopleKinds.users);
    expect(calls.at(-1)).toEqual({ kind: 'users', userIds: [] });
  });

  it('виды источников: по умолчанию роль записи, роль проекта и руководитель', () => {
    renderPeople(null);

    const kinds = optionsOf(s.rowRecipients);
    expect(kinds).toEqual([
      s.peopleKinds.record,
      s.peopleKinds.role,
      s.peopleKinds.field,
      s.peopleKinds.project_role,
      s.peopleKinds.manager_of,
      s.peopleKinds.users,
    ]);
    // Без allowNone «Не менять» в списке нет — участник обязан быть.
    expect(kinds).not.toContain(s.peopleNone);
  });

  it('заготовки источников: вид из пустого значения', () => {
    const { calls } = renderPeople(null);

    choose(s.rowRecipients, s.peopleKinds.field);
    expect(calls.at(-1)).toEqual({ kind: 'field', field });
    choose(s.rowRecipients, s.peopleKinds.record);
    expect(calls.at(-1)).toEqual({ kind: 'record', role: 'assignee' });
    choose(s.rowRecipients, s.peopleKinds.project_role);
    expect(calls.at(-1)).toEqual({ kind: 'project_role', role: 'manager' });
    choose(s.rowRecipients, s.peopleKinds.manager_of);
    expect(calls.at(-1)).toEqual({ kind: 'manager_of', of: 'assignee' });
  });

  it('«Сотрудники»: выбор и снятие человека', () => {
    const { calls } = renderPeople({ kind: 'users', userIds: [] });
    fireEvent.click(screen.getByRole('button', { name: `people:${s.peopleKinds.users}` }));
    expect(calls.at(-1)).toEqual({ kind: 'users', userIds: ['u1'] });

    cleanup();
    const picked = renderPeople({ kind: 'users', userIds: ['u1'] });
    fireEvent.click(screen.getByRole('button', { name: `people:${s.peopleKinds.users}` }));
    expect(picked.calls.at(-1)).toEqual({ kind: 'users', userIds: [] });
  });

  it('«Участник этой записи»: роль записи задачи', () => {
    const { calls } = renderPeople({ kind: 'record', role: 'assignee' });

    expect(optionsOf(s.peopleKinds.record)).toEqual([
      s.recordRoles.assignee,
      s.recordRoles.creator,
      s.recordRoles.coexecutors,
      s.recordRoles.observers,
    ]);
    choose(s.peopleKinds.record, s.recordRoles.observers);
    expect(calls.at(-1)).toEqual({ kind: 'record', role: 'observers' });
  });

  it('«Из поля»: только атрибуты «Сотрудник(и)»', () => {
    renderPeople({ kind: 'field', field });
    expect(optionsOf(s.peopleKinds.field)).toEqual(['Ответственный', 'Согласующий']);

    cleanup();
    const { calls } = renderPeople({ kind: 'field', field });
    choose(s.peopleKinds.field, 'Согласующий');
    expect(calls.at(-1)).toEqual({ kind: 'field', field: customFieldKey(OTHER_FIELD) });
  });

  it('«Роль в проекте» и «Руководитель»: параметр источника', () => {
    const { calls } = renderPeople({ kind: 'project_role', role: 'manager' });
    choose(s.peopleKinds.project_role, ui.automation.deciders.projectRole.observer);
    expect(calls.at(-1)).toEqual({ kind: 'project_role', role: 'observer' });

    cleanup();
    const head = renderPeople({ kind: 'manager_of', of: 'assignee' });
    choose(s.peopleKinds.manager_of, s.managerOf.creator);
    expect(head.calls.at(-1)).toEqual({ kind: 'manager_of', of: 'creator' });
  });

  it('письмо: без руководителя постановщика, роли записи — только постановщик', () => {
    renderPeople(null, { category: 'letter' });

    expect(optionsOf(s.rowRecipients)).toEqual([
      s.peopleKinds.record,
      s.peopleKinds.role,
      s.peopleKinds.field,
      s.peopleKinds.project_role,
      s.peopleKinds.users,
    ]);

    cleanup();
    renderPeople({ kind: 'record', role: 'creator' }, { category: 'letter' });
    expect(optionsOf(s.peopleKinds.record)).toEqual([s.recordRoles.creator]);
  });

  it('нет атрибутов «Сотрудник(и)» — вид «Из поля» недоступен с подсказкой', () => {
    state.definitions = [{ id: TEXT_FIELD, name: 'Тема', type: 'text' }];
    renderPeople(null);

    fireEvent.click(screen.getByRole('combobox', { name: s.rowRecipients }));
    const disabled = screen
      .getAllByRole('option')
      .find((option) => option.textContent === s.peopleKinds.field);
    expect(disabled?.getAttribute('aria-disabled')).toBe('true');
    expect(disabled?.getAttribute('title')).toBe(s.peopleNoUserFields);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  });

  it('только просмотр: списки недоступны', () => {
    renderPeople({ kind: 'record', role: 'assignee' }, { readOnly: true });

    expect(
      (screen.getByRole('combobox', { name: s.rowRecipients }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('combobox', { name: s.peopleKinds.record }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
