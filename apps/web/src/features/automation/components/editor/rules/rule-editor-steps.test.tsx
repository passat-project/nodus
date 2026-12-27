// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogStep, WorkflowDraftDocument, WorkflowRule } from '@nodus/contracts';
import { customFieldKey, ui } from '@nodus/contracts';

const FIELD = '00000000-0000-4000-8000-0000000000f1';
const OTHER_FIELD = '00000000-0000-4000-8000-0000000000f2';

vi.mock('../../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({
    data: [
      { id: '00000000-0000-4000-8000-0000000000f1', name: 'Срок', type: 'date' },
      { id: '00000000-0000-4000-8000-0000000000f2', name: 'Приоритет', type: 'list' },
    ],
  }),
}));
vi.mock('../../../../../shared/api/node-kinds.js', () => ({
  useNodeKinds: () => ({ data: [] }),
}));
vi.mock('../../../../../shared/registries/api/registries-api.js', () => ({
  useRegistries: () => ({ data: [] }),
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
      onClick={() => onToggle(selectedIds[0] ?? 'u1')}
    />
  ),
}));
vi.mock('../panel/use-step-lookups.js', () => ({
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
// Карточка шага — свой тест: здесь важна работа списка шагов правила.
vi.mock('../panel/step-card.js', () => ({
  StepCard: ({
    step,
    number,
    index,
    onChange,
    onMove,
    onRemove,
  }: {
    step: CatalogStep;
    number: string;
    index: number;
    onChange: (next: CatalogStep) => void;
    onMove: (to: number) => void;
    onRemove: () => void;
  }) => (
    <div data-testid={`step-${number}`}>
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

import { RuleEditor } from './rule-editor.js';

/** Настройка правила (#448): имя и владелец, событие-источник, список шагов
 *  правилом — те же карточки, что у кнопок. */

const r = ui.automation.rulesUi;
const s = ui.automation.steps;
const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';

const doc = {
  stages: [
    { id: S1, name: 'В работе' },
    { id: S2, name: 'Готово' },
  ],
  transitions: [],
} as unknown as WorkflowDraftDocument;

const step = (id: string): CatalogStep =>
  ({
    kind: 'notify',
    id,
    condition: null,
    recipients: [{ kind: 'record', role: 'assignee' }],
    text: { kind: 'text', text: '' },
  }) as unknown as CatalogStep;

const rule = (patch: Partial<WorkflowRule> = {}): WorkflowRule => ({
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Напомнить о сроке',
  enabled: true,
  ownerId: null,
  event: { kind: 'record_created' },
  conditions: [],
  steps: [],
  onAutomation: false,
  ...patch,
});

function renderEditor(patch: Partial<WorkflowRule> = {}, readOnly = false) {
  const calls: Partial<WorkflowRule>[] = [];
  const initial = rule(patch);
  function Harness() {
    const [current, setCurrent] = useState(initial);
    return (
      <RuleEditor
        rule={current}
        document={doc}
        category="task"
        typeId="type-1"
        readOnly={readOnly}
        onChange={(next) => {
          calls.push(next);
          setCurrent({ ...current, ...next });
        }}
      />
    );
  }
  render(<Harness />);
  return { calls };
}

const choose = (label: string, option: string) => {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  fireEvent.click(screen.getByRole('option', { name: option }));
};

const openAdd = () =>
  fireEvent.keyDown(screen.getByRole('button', { name: s.add }), { key: 'Enter' });

afterEach(cleanup);

describe('правило: шаги и событие (#448)', () => {
  it('имя сохраняется по уходу из поля и только при изменении', () => {
    const { calls } = renderEditor();
    // Подпись панели — не <label>: поле ищется единственным вводом правила.
    const input = screen.getByRole('textbox');

    fireEvent.blur(input);
    expect(calls).toEqual([]);

    fireEvent.change(input, { target: { value: 'Новое имя' } });
    fireEvent.blur(input);
    expect(calls.at(-1)).toEqual({ name: 'Новое имя' });
  });

  it('владелец правила выбирается и снимается', () => {
    const { calls } = renderEditor();

    fireEvent.click(screen.getByRole('button', { name: `people:${r.owner}` }));
    expect(calls.at(-1)).toEqual({ ownerId: 'u1' });

    cleanup();
    const picked = renderEditor({ ownerId: 'u1' });
    fireEvent.click(screen.getByRole('button', { name: `people:${r.owner}` }));
    expect(picked.calls.at(-1)).toEqual({ ownerId: null });
  });

  it('включение правила переключается', () => {
    const { calls } = renderEditor();

    fireEvent.click(screen.getByRole('switch', { name: new RegExp(r.enabled) }));
    expect(calls.at(-1)).toEqual({ enabled: false });
  });

  it('шаг добавляется в конец списка правила', () => {
    const { calls } = renderEditor();

    openAdd();
    fireEvent.click(screen.getByRole('menuitem', { name: s.kinds.notify }));

    const [added] = calls.at(-1)!.steps as CatalogStep[];
    expect(added).toMatchObject({
      kind: 'notify',
      recipients: [{ kind: 'record', role: 'assignee' }],
    });
    expect(screen.getByTestId('step-1')).toBeTruthy();
  });

  it('шаги правила переставляются, меняются и удаляются', () => {
    const { calls } = renderEditor({ steps: [step('a'), step('b')] });

    fireEvent.click(screen.getByRole('button', { name: 'ниже:1' }));
    expect((calls.at(-1)!.steps as CatalogStep[]).map((entry) => entry.id)).toEqual(['b', 'a']);

    fireEvent.click(screen.getByRole('button', { name: 'изменить:2' }));
    expect(calls.at(-1)!.steps?.[1]).toMatchObject({ id: 'a', condition: { kind: 'formula' } });

    fireEvent.click(screen.getByRole('button', { name: 'удалить:1' }));
    expect((calls.at(-1)!.steps as CatalogStep[]).map((entry) => entry.id)).toEqual(['a']);
  });

  it('только просмотр: шагов не добавить', () => {
    renderEditor({}, true);

    expect(screen.queryByRole('button', { name: s.add })).toBeNull();
  });
});

describe('правило: событие-источник (#448)', () => {
  it('«Статус достигнут»: первый статус документа и его смена', () => {
    const { calls } = renderEditor();

    choose(r.rowEvent, r.events.stage_reached);
    expect(calls.at(-1)).toEqual({ event: { kind: 'stage_reached', stageId: S1 } });

    choose(r.events.stage_reached, 'Готово');
    expect(calls.at(-1)).toEqual({ event: { kind: 'stage_reached', stageId: S2 } });
  });

  it('«Поле изменилось»: первый атрибут и его смена', () => {
    const { calls } = renderEditor();

    choose(r.rowEvent, r.events.field_changed);
    expect(calls.at(-1)).toEqual({
      event: { kind: 'field_changed', field: customFieldKey(FIELD) },
    });
    expect(screen.getByRole('combobox', { name: r.events.field_changed }).textContent).toBe('Срок');

    // Смена атрибута-источника: правка остаётся событием «поле изменилось».
    choose(r.events.field_changed, 'Приоритет');
    expect(calls.at(-1)).toEqual({
      event: { kind: 'field_changed', field: customFieldKey(OTHER_FIELD) },
    });
  });

  it('простое событие: заготовка без параметров', () => {
    const { calls } = renderEditor({ event: { kind: 'stage_reached', stageId: S2 } });

    choose(r.rowEvent, r.events.record_created);
    expect(calls.at(-1)).toEqual({ event: { kind: 'record_created' } });
    expect(screen.queryByRole('combobox', { name: r.events.stage_reached })).toBeNull();
  });
});
