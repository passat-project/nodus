// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogStep, WorkflowNestedStep } from '@nodus/contracts';
import { STEP_LIMITS, customFieldKey, ui } from '@nodus/contracts';

const LETTER_FIELD = '00000000-0000-4000-8000-0000000000f1';

vi.mock('../../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({
    data: [{ id: '00000000-0000-4000-8000-0000000000f1', name: 'Письмо', type: 'letter' }],
  }),
}));
vi.mock('./step-card.js', () => ({
  StepCard: ({
    step,
    number,
    index,
    onChange,
    onMove,
    onRemove,
  }: {
    step: WorkflowNestedStep;
    number: string;
    index: number;
    onChange: (next: WorkflowNestedStep) => void;
    onMove: (to: number) => void;
    onRemove: () => void;
  }) => (
    <div data-testid={`nested-${number}`}>
      <button type="button" aria-label={`изменить:${number}`} onClick={() => onChange(step)} />
      <button type="button" aria-label={`выше:${number}`} onClick={() => onMove(index - 1)} />
      <button type="button" aria-label={`ниже:${number}`} onClick={() => onMove(index + 1)} />
      <button type="button" aria-label={`удалить:${number}`} onClick={onRemove} />
    </div>
  ),
}));

import { NestedSteps } from './step-nested.js';

/** Вложенные шаги «для каждой записи» (#634): та же карточка, хозяин —
 *  очередная запись выборки; словарь шагов — категории записи цикла. */

const s = ui.automation.steps;

const lookups = {
  fieldName: () => null,
  typeName: () => null,
  buttonName: () => null,
  stageName: () => null,
  userName: () => null,
  templateName: () => null,
};

type ForEach = Extract<CatalogStep, { kind: 'for_each' }>;

const child = (id: string, kind: WorkflowNestedStep['kind'] = 'notify'): WorkflowNestedStep =>
  ({
    kind,
    id,
    condition: null,
    recipients: [{ kind: 'record', role: 'assignee' }],
    text: { kind: 'text', text: '' },
  }) as unknown as WorkflowNestedStep;

const forEach = (patch: Partial<ForEach> = {}): ForEach =>
  ({
    kind: 'for_each',
    id: 'fe-1',
    condition: null,
    target: { subject: { kind: 'subtasks' }, where: [], excludeHost: false },
    steps: [],
    ...patch,
  }) as ForEach;

function renderNested(step: ForEach, readOnly = false) {
  const calls: ForEach[] = [];
  function Harness() {
    const [current, setCurrent] = useState(step);
    return (
      <NestedSteps
        step={current}
        number="1"
        index={0}
        count={1}
        category="task"
        typeId="type-1"
        types={[]}
        lookups={lookups}
        readOnly={readOnly}
        onChange={(next) => {
          calls.push(next);
          setCurrent(next);
        }}
        onMove={vi.fn()}
        onRemove={vi.fn()}
      />
    );
  }
  render(<Harness />);
  return { calls };
}

const openMenu = (name: string) =>
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' });

const menuItems = () => screen.getAllByRole('menuitem').map((item) => item.textContent);

afterEach(cleanup);

describe('вложенные шаги «для каждой записи» (#634)', () => {
  it('пусто: подсказка хозяина и меню шагов задачи', () => {
    renderNested(forEach());

    expect(screen.getByText(s.nestedHint)).toBeTruthy();
    expect(screen.getByText(s.nestedEmpty)).toBeTruthy();
    openMenu(s.addNested);
    // «Для каждой записи» внутрь себя не вкладывается.
    expect(menuItems()).toEqual([
      s.kinds.set_fields,
      s.kinds.set_participants,
      s.kinds.link_records,
      s.kinds.transition,
      s.kinds.notify,
      s.kinds.post_message,
      s.kinds.create_tasks,
    ]);
  });

  it('добавление: заготовка вложенного шага категории записи', () => {
    const { calls } = renderNested(forEach());

    openMenu(s.addNested);
    fireEvent.click(screen.getByRole('menuitem', { name: s.kinds.notify }));

    const [added] = calls.at(-1)!.steps;
    expect(added).toMatchObject({
      kind: 'notify',
      recipients: [{ kind: 'record', role: 'assignee' }],
    });
    expect(screen.getByTestId('nested-1.1')).toBeTruthy();
  });

  it('запись цикла — письмо: словарь письма и постановщик получателем', () => {
    const { calls } = renderNested(
      forEach({
        target: {
          subject: { kind: 'ref_field', field: customFieldKey(LETTER_FIELD) },
          where: [],
          excludeHost: false,
        },
      }),
    );

    openMenu(s.addNested);
    expect(menuItems()).toEqual([
      s.kinds.set_fields,
      s.kinds.transition,
      s.kinds.notify,
      s.kinds.post_message,
      s.kinds.create_tasks,
    ]);
    fireEvent.click(screen.getByRole('menuitem', { name: s.kinds.notify }));
    expect(calls.at(-1)!.steps[0]).toMatchObject({
      recipients: [{ kind: 'record', role: 'creator' }],
    });
  });

  it('нумерация: шаг цикла читается «1.2»', () => {
    renderNested(forEach({ steps: [child('c1'), child('c2')] }));

    expect(screen.getByTestId('nested-1.1')).toBeTruthy();
    expect(screen.getByTestId('nested-1.2')).toBeTruthy();
  });

  it('порядок внутри цикла: перестановка и границы', () => {
    const { calls } = renderNested(forEach({ steps: [child('c1'), child('c2')] }));

    fireEvent.click(screen.getByRole('button', { name: 'ниже:1.1' }));
    expect(calls.at(-1)!.steps.map((entry) => entry.id)).toEqual(['c2', 'c1']);

    fireEvent.click(screen.getByRole('button', { name: 'выше:1.1' }));
    expect(calls.at(-1)!.steps.map((entry) => entry.id)).toEqual(['c2', 'c1']);
  });

  it('правка и удаление вложенного шага', () => {
    const { calls } = renderNested(forEach({ steps: [child('c1'), child('c2')] }));

    fireEvent.click(screen.getByRole('button', { name: 'изменить:1.2' }));
    expect(calls.at(-1)!.steps.map((entry) => entry.id)).toEqual(['c1', 'c2']);

    fireEvent.click(screen.getByRole('button', { name: 'удалить:1.1' }));
    expect(calls.at(-1)!.steps.map((entry) => entry.id)).toEqual(['c2']);
  });

  it('потолок вложенных и просмотр: добавления нет', () => {
    renderNested(
      forEach({
        steps: Array.from({ length: STEP_LIMITS.nested }, (_unused, index) => child(`c${index}`)),
      }),
    );
    expect(screen.queryByRole('button', { name: s.addNested })).toBeNull();

    cleanup();
    renderNested(forEach(), true);
    expect(screen.queryByRole('button', { name: s.addNested })).toBeNull();
  });
});
