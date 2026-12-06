// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProcessType, StepText, StepTransitionTarget } from '@nodus/contracts';
import { STEP_LIMITS, ui } from '@nodus/contracts';

const state = vi.hoisted(() => ({ transitions: [] as unknown[] }));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  // Маршрут типа из «Куда»: кнопки, которые шаг может нажать.
  useQuery: () => ({
    data: {
      document: {
        transitions: state.transitions,
        stages: [{ id: 'stage-1', name: 'В работе' }],
      },
    },
  }),
}));
vi.mock('../../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [] }),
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

import { StepTextEditor, StepTransitionTargetEditor } from './step-parts.js';

/** Части шага (#634): текст уведомления/сообщения (текст или формула) и
 *  «куда» перевода — кнопка типа или итог. */

const s = ui.automation.steps;

const TYPE = {
  id: 'type-1',
  name: 'Стандартный',
  workflowId: 'wf-1',
  archivedAt: null,
} as unknown as ProcessType;
const OTHER_TYPE = {
  id: 'type-2',
  name: 'Срочный',
  workflowId: 'wf-2',
  archivedAt: null,
} as unknown as ProcessType;

const choose = (label: string, option: string) => {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  fireEvent.click(screen.getByRole('option', { name: option }));
};

afterEach(() => {
  cleanup();
  state.transitions = [];
});

describe('текст шага (#634)', () => {
  it('готовый текст: правка пишется в форму шага', () => {
    const onChange = vi.fn();
    render(
      <StepTextEditor
        value={{ kind: 'text', text: 'Готово' }}
        category="task"
        readOnly={false}
        onChange={onChange}
      />,
    );

    const area = screen.getByRole('textbox', { name: s.rowText });
    expect((area as HTMLTextAreaElement).value).toBe('Готово');
    expect(area.getAttribute('maxLength')).toBe(String(STEP_LIMITS.text));
    fireEvent.change(area, { target: { value: 'Принято' } });
    expect(onChange).toHaveBeenCalledWith({ kind: 'text', text: 'Принято' });
  });

  it('формулой: режим ждёт AST, шаг меняется только с ним', () => {
    const onChange = vi.fn();
    render(
      <StepTextEditor
        value={{ kind: 'text', text: '' }}
        category="task"
        readOnly={false}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole('radio', { name: new RegExp(s.textModes.formula) }));
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: `формула:${s.rowText}` }));
    expect(onChange).toHaveBeenCalledWith({
      kind: 'formula',
      formula: { kind: 'literal', value: 'x' },
    });
  });

  it('возврат к тексту очищает формулу', () => {
    const onChange = vi.fn();
    const value: StepText = { kind: 'formula', formula: { kind: 'literal', value: 'x' } };
    render(<StepTextEditor value={value} category="task" readOnly={false} onChange={onChange} />);

    // Подпись режима начинается с «Текст» — подсказка тоже содержит слово.
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(`^${s.textModes.text}`) }));
    expect(onChange).toHaveBeenCalledWith({ kind: 'text', text: '' });
  });
});

describe('куда переводит шаг (#634)', () => {
  it('итог: смена итога', () => {
    const onChange = vi.fn();
    render(
      <StepTransitionTargetEditor
        value={{ kind: 'outcome', outcome: 'success' }}
        types={[TYPE]}
        readOnly={false}
        onChange={onChange}
      />,
    );

    choose(s.rowOutcome, ui.automation.outcomeRejected);
    expect(onChange).toHaveBeenCalledWith({ kind: 'outcome', outcome: 'rejected' });
  });

  it('кнопка: режим подставляет первый тип, кнопка ещё не выбрана', () => {
    const onChange = vi.fn();
    render(
      <StepTransitionTargetEditor
        value={{ kind: 'outcome', outcome: 'success' }}
        types={[TYPE]}
        readOnly={false}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByRole('radio', { name: new RegExp(s.toModes.button) }));
    expect(onChange).toHaveBeenCalledWith({
      kind: 'button',
      typeId: TYPE.id,
      transitionId: '',
    });
  });

  it('кнопка: смена типа сбрасывает выбранную кнопку', () => {
    const onChange = vi.fn();
    const value: StepTransitionTarget = { kind: 'button', typeId: TYPE.id, transitionId: 'btn-1' };
    render(
      <StepTransitionTargetEditor
        value={value}
        types={[TYPE, OTHER_TYPE]}
        readOnly={false}
        onChange={onChange}
      />,
    );

    choose(s.rowType, OTHER_TYPE.name);
    expect(onChange).toHaveBeenCalledWith({
      kind: 'button',
      typeId: OTHER_TYPE.id,
      transitionId: '',
    });
  });

  it('кнопки маршрута типа: имя и статусы в подписи, выбор пишется в шаг', () => {
    state.transitions = [
      { id: 'btn-1', name: 'Согласовать', fromStageId: 'stage-1', toStageId: null },
    ];
    const onChange = vi.fn();
    const value: StepTransitionTarget = { kind: 'button', typeId: TYPE.id, transitionId: '' };
    render(
      <StepTransitionTargetEditor
        value={value}
        types={[TYPE]}
        readOnly={false}
        onChange={onChange}
      />,
    );

    choose(s.rowButton, `Согласовать · В работе → ${ui.automation.anyStatus}`);
    expect(onChange).toHaveBeenCalledWith({ ...value, transitionId: 'btn-1' });
  });

  it('у маршрута нет кнопок: список недоступен и объясняет почему', () => {
    render(
      <StepTransitionTargetEditor
        value={{ kind: 'button', typeId: TYPE.id, transitionId: '' }}
        types={[TYPE]}
        readOnly={false}
        onChange={vi.fn()}
      />,
    );

    const button = screen.getByRole('combobox', { name: s.rowButton });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(button.textContent).toBe(s.buttonNone);
  });
});
