// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogStep, StepCondition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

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
vi.mock('./condition-query-editor.js', () => ({
  ConditionQueryRows: ({ onChange }: { onChange: (q: unknown) => void }) => (
    <button
      type="button"
      aria-label="выборка"
      onClick={() =>
        onChange({
          subject: { kind: 'self' },
          where: [{ kind: 'system_state', state: 'active' }],
          quantifier: 'all',
        })
      }
    />
  ),
}));
vi.mock('./step-body.js', () => ({
  StepBody: () => <div data-testid="step-body" />,
}));

import { StepCard } from './step-card.js';

/** Карточка шага (#634): свёрнутая читается фразой, развёрнутая — конструктор
 *  «Если → …»; порядок и удаление — строкой карточки. */

const s = ui.automation.steps;

const NOTIFY = {
  kind: 'notify',
  id: 'step-1',
  condition: null,
  recipients: [{ kind: 'record', role: 'assignee' }],
  text: { kind: 'text', text: 'Готово' },
} as CatalogStep;

const RECORDS_CONDITION: StepCondition = {
  kind: 'records',
  query: { subject: { kind: 'self' }, where: [], quantifier: 'all' },
};

const lookups = {
  fieldName: () => null,
  typeName: () => null,
  buttonName: () => null,
  stageName: () => null,
  userName: () => null,
  templateName: () => null,
};

/** Карточка управляемая: правка шага возвращается пропом — как в редакторе. */
function renderCard(
  patch: Partial<CatalogStep> = {},
  options: { readOnly?: boolean; defaultOpen?: boolean; index?: number } = {},
) {
  const onMove = vi.fn();
  const onRemove = vi.fn();
  const calls: CatalogStep[] = [];
  const initial = { ...NOTIFY, ...patch } as CatalogStep;
  function Harness() {
    const [step, setStep] = useState(initial);
    return (
      <StepCard
        step={step}
        number={String((options.index ?? 0) + 1)}
        index={options.index ?? 0}
        count={3}
        category="task"
        typeId="type-1"
        types={[]}
        lookups={lookups}
        readOnly={options.readOnly ?? false}
        defaultOpen={options.defaultOpen}
        onChange={(next) => {
          calls.push(next);
          setStep(next);
        }}
        onMove={onMove}
        onRemove={onRemove}
      />
    );
  }
  render(<Harness />);
  return { calls, onMove, onRemove };
}

const choose = (label: string, option: string) => {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  fireEvent.click(screen.getByRole('option', { name: option }));
};

afterEach(cleanup);

describe('карточка шага (#634)', () => {
  it('свёрнутая: вид шага и фраза «что сделает», тело не рендерится', () => {
    renderCard();

    expect(screen.getByText(s.kinds.notify)).toBeTruthy();
    expect(screen.getByText(/Уведомить: ответственный/)).toBeTruthy();
    expect(screen.queryByTestId('step-body')).toBeNull();
    expect(screen.getByRole('button', { expanded: false })).toBeTruthy();
  });

  it('заголовок разворачивает карточку и сворачивает обратно', () => {
    renderCard();

    fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(screen.getByTestId('step-body')).toBeTruthy();
    expect(screen.getByRole('button', { expanded: true })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { expanded: true }));
    expect(screen.queryByTestId('step-body')).toBeNull();
  });

  it('defaultOpen: только что добавленный шаг сразу открыт', () => {
    renderCard({}, { defaultOpen: true });

    expect(screen.getByTestId('step-body')).toBeTruthy();
  });

  it('порядок и корзина зовут обработчики шага', () => {
    const { onMove, onRemove } = renderCard({}, { index: 1 });

    fireEvent.click(screen.getByRole('button', { name: ui.automation.moveUp }));
    expect(onMove).toHaveBeenCalledWith(0);
    fireEvent.click(screen.getByRole('button', { name: ui.automation.moveDown }));
    expect(onMove).toHaveBeenCalledWith(2);
    fireEvent.click(screen.getByRole('button', { name: s.remove }));
    expect(onRemove).toHaveBeenCalled();
  });

  it('только просмотр: ни стрелок, ни корзины', () => {
    renderCard({}, { readOnly: true });

    expect(screen.queryByRole('button', { name: ui.automation.moveUp })).toBeNull();
    expect(screen.queryByRole('button', { name: s.remove })).toBeNull();
  });

  it('условие «по записям» пишется в шаг и показывает выборку', () => {
    const { calls } = renderCard({}, { defaultOpen: true });

    choose(s.rowCondition, s.conditionRecords);

    expect(calls.at(-1)).toEqual({ ...NOTIFY, condition: RECORDS_CONDITION });
    expect(screen.getByText(s.conditionHint)).toBeTruthy();

    // Правка самой выборки остаётся условием «по записям» шага.
    fireEvent.click(screen.getByRole('button', { name: 'выборка' }));
    expect(calls.at(-1)).toEqual({
      ...NOTIFY,
      condition: {
        kind: 'records',
        query: {
          subject: { kind: 'self' },
          where: [{ kind: 'system_state', state: 'active' }],
          quantifier: 'all',
        },
      },
    });
  });

  it('условие «Всегда» снимает условие шага', () => {
    const { calls } = renderCard(
      { condition: RECORDS_CONDITION },
      {
        defaultOpen: true,
      },
    );

    choose(s.rowCondition, s.conditionAlways);

    expect(calls.at(-1)).toEqual({ ...NOTIFY, condition: null });
  });

  it('условие формулой: режим ждёт формулу, шаг меняется только с ней', () => {
    const { calls } = renderCard({}, { defaultOpen: true });

    choose(s.rowCondition, s.conditionFormula);
    // «Формула без формулы» в черновике не живёт: условие появляется с AST.
    expect(calls).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: `формула:${s.conditionFormula}` }));
    expect(calls.at(-1)).toEqual({
      ...NOTIFY,
      condition: { kind: 'formula', formula: { kind: 'literal', value: 'x' } },
    });
  });

  it('переход на формулу снимает условие по записям', () => {
    const { calls } = renderCard(
      { condition: RECORDS_CONDITION },
      {
        defaultOpen: true,
      },
    );

    choose(s.rowCondition, s.conditionFormula);

    expect(calls.at(-1)).toEqual({ ...NOTIFY, condition: null });
    expect(screen.getByRole('button', { name: `формула:${s.conditionFormula}` })).toBeTruthy();
  });
});
