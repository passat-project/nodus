// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogStep, WorkflowDraftDocument, WorkflowDraftTransition } from '@nodus/contracts';
import { STEP_LIMITS, ui } from '@nodus/contracts';

const patch = vi.hoisted(() => vi.fn());
/** Правку правил стор владельца применяет: тест подставляет свой «стор». */
const apply = vi.hoisted(() => ({
  current: (() => undefined) as (rules: WorkflowDraftTransition['rules']) => void,
}));
vi.mock('./use-patch-rules.js', () => ({
  usePatchRules: () => (next: WorkflowDraftTransition['rules']) => {
    patch(next);
    apply.current(next);
  },
}));
vi.mock('./use-step-lookups.js', () => ({
  useStepLookups: () => ({
    types: [],
    fieldName: () => null,
    typeName: () => null,
    buttonName: () => null,
    stageName: () => null,
    userName: () => null,
    templateName: () => null,
  }),
}));
// Соседние блоки раздела у своих тестов: здесь важна работа списка шагов.
vi.mock('./transition-sections.js', () => ({
  RulesSection: () => <div data-testid="rules-section" />,
}));
vi.mock('./assign-number-rule.js', () => ({
  AssignNumberRule: () => <div data-testid="assign-number" />,
}));
vi.mock('./step-card.js', () => ({
  StepCard: ({
    step,
    number,
    index,
    defaultOpen,
    onChange,
    onMove,
    onRemove,
  }: {
    step: CatalogStep;
    number: string;
    index: number;
    defaultOpen?: boolean;
    onChange: (next: CatalogStep) => void;
    onMove: (to: number) => void;
    onRemove: () => void;
  }) => (
    <div data-testid={`step-${number}`} data-open={String(defaultOpen ?? false)}>
      <button
        type="button"
        aria-label={`изменить:${number}`}
        onClick={() =>
          onChange({
            ...step,
            condition: { kind: 'formula', formula: { kind: 'literal', value: 'x' } },
          })
        }
      />
      <button type="button" aria-label={`выше:${number}`} onClick={() => onMove(index - 1)} />
      <button type="button" aria-label={`ниже:${number}`} onClick={() => onMove(index + 1)} />
      <button type="button" aria-label={`удалить:${number}`} onClick={onRemove} />
    </div>
  ),
}));

import { StepsSection } from './steps-section.js';

/** Раздел «Шаги» окна настроек (#634): один список `rules.steps`, «до смены
 *  статуса» — отдельным блоком, добавление — меню каталога. */

const s = ui.automation.steps;
const S1 = 'stage-1';

const step = (id: string, kind: CatalogStep['kind'] = 'set_fields'): CatalogStep =>
  ({
    kind,
    id,
    condition: null,
    target: { subject: { kind: 'self' }, where: [], excludeHost: false },
    writes: [],
  }) as unknown as CatalogStep;

const doc = {
  stages: [{ id: S1, name: 'В работе' }],
  transitions: [],
} as unknown as WorkflowDraftDocument;

const owner = (
  steps: CatalogStep[],
  extra: Partial<WorkflowDraftTransition> = {},
): WorkflowDraftTransition =>
  ({
    id: 'tr-1',
    toStageId: S1,
    rules: { conditions: [], validators: [], steps },
    ...extra,
  }) as unknown as WorkflowDraftTransition;

/** Раздел управляемый: правка правил возвращается владельцу — как в сторе. */
function renderSection(
  steps: CatalogStep[],
  options: {
    kind?: 'transition' | 'action';
    category?: 'task' | 'letter';
    readOnly?: boolean;
    extra?: Partial<WorkflowDraftTransition>;
  } = {},
) {
  const initial = owner(steps, options.extra);
  function Harness() {
    const [rules, setRules] = useState(initial.rules);
    apply.current = setRules;
    return (
      <StepsSection
        owner={{ ...initial, rules }}
        kind={options.kind ?? 'action'}
        document={doc}
        category={options.category ?? 'task'}
        typeId="type-1"
        readOnly={options.readOnly ?? false}
      />
    );
  }
  render(<Harness />);
}

const patchedSteps = (): CatalogStep[] => patch.mock.calls.at(-1)?.[0].steps as CatalogStep[];

const openMenu = (name: string) =>
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('раздел «Шаги» (#634)', () => {
  it('пусто у действия: объяснение и меню каталога', () => {
    renderSection([]);

    expect(screen.getByText(s.leadAction)).toBeTruthy();
    expect(screen.getByText(s.emptyAction)).toBeTruthy();
    openMenu(s.add);
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      s.kinds.set_fields,
      s.kinds.set_participants,
      s.kinds.link_records,
      s.kinds.transition,
      s.kinds.for_each,
      s.kinds.notify,
      s.kinds.post_message,
      s.kinds.create_tasks,
      s.kinds.add_registry_row,
      s.kinds.update_registry_row,
      s.kinds.delete_registry_row,
    ]);
  });

  it('добавление шага: заготовка каталога в конец списка и сразу открыта', () => {
    renderSection([]);

    openMenu(s.add);
    fireEvent.click(screen.getByRole('menuitem', { name: s.kinds.notify }));

    const [added] = patchedSteps();
    expect(added).toMatchObject({
      kind: 'notify',
      condition: null,
      recipients: [{ kind: 'record', role: 'assignee' }],
      text: { kind: 'text', text: '' },
    });
    expect(typeof added!.id).toBe('string');
    // Новый шаг открыт: его надо донастроить.
    expect(screen.getByTestId('step-1').dataset['open']).toBe('true');
  });

  it('письмо: каталог без участников и связей задачи', () => {
    renderSection([], { category: 'letter' });

    openMenu(s.add);
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      s.kinds.set_fields,
      s.kinds.transition,
      s.kinds.for_each,
      s.kinds.notify,
      s.kinds.post_message,
      s.kinds.create_tasks,
      s.kinds.add_registry_row,
      s.kinds.update_registry_row,
      s.kinds.delete_registry_row,
    ]);
  });

  it('порядок: стрелки переставляют шаги, границы не двигаются', () => {
    renderSection([step('a'), step('b')]);

    fireEvent.click(screen.getByRole('button', { name: 'ниже:1' }));
    expect(patchedSteps().map((entry) => entry.id)).toEqual(['b', 'a']);

    // Граница списка: правка возвращает тот же порядок (стор её не примет).
    patch.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'выше:1' }));
    expect(patchedSteps().map((entry) => entry.id)).toEqual(['b', 'a']);
  });

  it('правка и удаление шага адресуются его месту в списке', () => {
    renderSection([step('a'), step('b')]);

    fireEvent.click(screen.getByRole('button', { name: 'изменить:2' }));
    const changed = patchedSteps();
    expect(changed[0]!.id).toBe('a');
    expect(changed[1]).toMatchObject({ id: 'b', condition: { kind: 'formula' } });

    fireEvent.click(screen.getByRole('button', { name: 'удалить:1' }));
    expect(patchedSteps().map((entry) => entry.id)).toEqual(['b']);
  });

  it('переход: блок «До смены статуса» — правила, у действия — номер', () => {
    renderSection([], { kind: 'transition' });
    expect(screen.getByText(s.before)).toBeTruthy();
    expect(screen.getByTestId('rules-section')).toBeTruthy();

    cleanup();
    renderSection([], { kind: 'action' });
    expect(screen.getByTestId('assign-number')).toBeTruthy();
  });

  it('письмо-действие: номера нет — только шаги', () => {
    renderSection([], { kind: 'action', category: 'letter' });

    expect(screen.queryByTestId('assign-number')).toBeNull();
    expect(screen.queryByText(s.before)).toBeNull();
  });

  it('потолок шагов и просмотр: добавления нет', () => {
    renderSection([], { readOnly: true });
    expect(screen.queryByRole('button', { name: s.add })).toBeNull();

    cleanup();
    renderSection(Array.from({ length: STEP_LIMITS.steps }, (_unused, index) => step(`s${index}`)));
    expect(screen.queryByRole('button', { name: s.add })).toBeNull();
    expect(screen.getAllByTestId(/step-/)).toHaveLength(STEP_LIMITS.steps);
  });
});
