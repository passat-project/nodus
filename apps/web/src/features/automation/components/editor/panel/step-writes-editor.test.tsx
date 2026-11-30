// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProcessCategory, StepFieldWrite } from '@nodus/contracts';
import { STEP_LIMITS, customFieldKey, ui } from '@nodus/contracts';

const F_TEXT = '00000000-0000-4000-8000-0000000000f1';

vi.mock('../../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: (module?: string) => ({
    data:
      module === undefined
        ? [
            { id: '00000000-0000-4000-8000-0000000000f1', name: 'Комплект', type: 'text' },
            // Счётчик пишет движок: в списке полей шага его нет.
            { id: '00000000-0000-4000-8000-0000000000f2', name: 'Номер', type: 'counter' },
          ]
        : [{ id: '00000000-0000-4000-8000-0000000000f1', name: 'Комплект', type: 'text' }],
  }),
}));
vi.mock('../../../../../shared/custom-fields/value-editor.js', () => ({
  CustomFieldEditor: ({
    definition,
    onCommit,
  }: {
    definition: { name: string };
    onCommit: (value: unknown) => void;
  }) => (
    <button
      type="button"
      aria-label={`значение:${definition.name}`}
      onClick={() => onCommit('К-12')}
    />
  ),
}));
vi.mock('../../../../../shared/custom-fields/formula/type-formula-control.js', () => ({
  TypeFormulaControl: ({ label, onChange }: { label: string; onChange: (f: unknown) => void }) => (
    <button
      type="button"
      aria-label={`формула:${label}`}
      onClick={() => onChange({ kind: 'literal', value: 'x' })}
    />
  ),
}));

import { StepWritesEditor } from './step-writes-editor.js';

/** Поля шага «Изменить поля» (#634): строка «поле → как задать → значение»,
 *  системные срок и приоритет, пустое значение очищает поле. */

const s = ui.automation.steps;
const FIELD = customFieldKey(F_TEXT);

const write = (field: string, patch: Partial<StepFieldWrite> = {}): StepFieldWrite =>
  ({ field, value: { kind: 'value', value: null }, ...patch }) as StepFieldWrite;

function renderWrites(
  writes: StepFieldWrite[],
  options: { category?: ProcessCategory; allowPriority?: boolean; readOnly?: boolean } = {},
) {
  const calls: StepFieldWrite[][] = [];
  render(
    <StepWritesEditor
      writes={writes}
      category={options.category ?? 'task'}
      allowPriority={options.allowPriority}
      readOnly={options.readOnly ?? false}
      onChange={(next) => calls.push(next)}
    />,
  );
  return { calls };
}

const choose = (label: string, option: string) => {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  fireEvent.click(screen.getByRole('option', { name: option }));
};

afterEach(cleanup);

describe('шаг «Изменить поля» (#634)', () => {
  it('пусто: объяснение и добавление первого свободного поля', () => {
    const { calls } = renderWrites([]);

    expect(screen.getByText(s.writeEmpty)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(s.addWrite) }));
    expect(calls.at(-1)).toEqual([write('deadline')]);
  });

  it('свободное поле: сначала системные срок и приоритет, потом атрибуты', () => {
    renderWrites([write('deadline')]);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(s.addWrite) }));
    expect(screen.getByRole('button', { name: new RegExp(s.addWrite) })).toBeTruthy();

    cleanup();
    const { calls } = renderWrites([write('deadline'), write('priority')]);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(s.addWrite) }));
    expect(calls.at(-1)).toEqual([write('deadline'), write('priority'), write(FIELD)]);
  });

  it('письмо (#463): первым идёт системное поле письма — срок', () => {
    const { calls } = renderWrites([], { category: 'letter' });

    fireEvent.click(screen.getByRole('button', { name: new RegExp(s.addWrite) }));
    expect(calls.at(-1)).toEqual([write('deadline')]);
  });

  it('смена поля сбрасывает значение: старое значение чужому полю не годится', () => {
    const { calls } = renderWrites([write('deadline')]);

    choose(s.rowFields, 'Комплект');

    expect(calls.at(-1)).toEqual([write(FIELD)]);
  });

  it('приоритет и срок — системные поля задачи', () => {
    const { calls } = renderWrites([write('priority'), write('deadline')]);

    choose(s.systemFields.priority, s.priorities.urgent);
    expect(calls.at(-1)?.[0]).toEqual({
      field: 'priority',
      value: { kind: 'value', value: 'urgent' },
    });

    fireEvent.change(screen.getByLabelText(s.systemFields.deadline), {
      target: { value: '2026-11-20' },
    });
    expect(calls.at(-1)?.[1]).toEqual({
      field: 'deadline',
      value: { kind: 'value', value: new Date('2026-11-20T18:00:00').toISOString() },
    });
  });

  it('пустая дата очищает поле', () => {
    const { calls } = renderWrites([
      write('deadline', { value: { kind: 'value', value: '2026-11-20T15:00:00.000Z' } }),
    ]);

    fireEvent.change(screen.getByLabelText(s.systemFields.deadline), { target: { value: '' } });
    expect(calls.at(-1)?.[0]).toEqual({ field: 'deadline', value: { kind: 'value', value: null } });
  });

  it('атрибут пишется редактором карточки', () => {
    const { calls } = renderWrites([write(FIELD)]);

    fireEvent.click(screen.getByRole('button', { name: 'значение:Комплект' }));
    expect(calls.at(-1)?.[0]).toEqual({ field: FIELD, value: { kind: 'value', value: 'К-12' } });
  });

  it('«Формулой»: режим строки, значение — с посчитанной формулой', () => {
    const { calls } = renderWrites([write('deadline')]);

    choose(s.valueModes.value, s.valueModes.formula);
    // Формула без формулы в черновике не живёт: строка ждёт AST.
    expect(calls).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: `формула:${s.systemFields.deadline}` }));
    expect(calls.at(-1)?.[0]).toEqual({
      field: 'deadline',
      value: { kind: 'formula', formula: { kind: 'literal', value: 'x' } },
    });
  });

  it('возврат к «Значению» очищает поле', () => {
    const { calls } = renderWrites([
      write('deadline', { value: { kind: 'formula', formula: { kind: 'literal', value: 'x' } } }),
    ]);

    choose(s.valueModes.value, s.valueModes.value);
    expect(calls.at(-1)?.[0]).toEqual({ field: 'deadline', value: { kind: 'value', value: null } });
  });

  it('строка убирается, а при потолке полей добавления нет', () => {
    const { calls } = renderWrites([write('deadline'), write(FIELD)]);
    fireEvent.click(screen.getAllByRole('button', { name: s.removeWrite })[0]!);
    expect(calls.at(-1)).toEqual([write(FIELD)]);

    cleanup();
    renderWrites(Array.from({ length: STEP_LIMITS.writes }, () => write(FIELD)));
    expect(screen.queryByRole('button', { name: new RegExp(s.addWrite) })).toBeNull();
  });

  it('только просмотр: без добавления и удаления; окно перевода без приоритета', () => {
    renderWrites([write('deadline')], { readOnly: true });
    expect(screen.queryByRole('button', { name: new RegExp(s.addWrite) })).toBeNull();
    expect(screen.queryByRole('button', { name: s.removeWrite })).toBeNull();

    cleanup();
    renderWrites([write('deadline')], { allowPriority: false });
    fireEvent.click(screen.getByRole('combobox', { name: s.rowFields }));
    const options = screen.getAllByRole('option').map((option) => option.textContent);
    expect(options).toEqual([s.systemFields.deadline, 'Комплект']);
  });
});

describe('поля шага — вид записи', () => {
  it('атрибут письма доступен в списке полей', () => {
    renderWrites([write(FIELD)], { category: 'letter' });
    fireEvent.click(screen.getByRole('combobox', { name: s.rowFields }));
    const names = screen.getAllByRole('option').map((option) => option.textContent);
    // Поля письма (#463): срок, резолюция и люди письма; приоритета задачи нет.
    expect(names).toEqual([
      s.systemFields.deadline,
      s.systemFields.resolution,
      s.systemFields.executor,
      s.systemFields.resolver,
      s.systemFields.addressee,
      'Комплект',
    ]);
    expect(names).not.toContain(s.systemFields.priority);
  });
});
