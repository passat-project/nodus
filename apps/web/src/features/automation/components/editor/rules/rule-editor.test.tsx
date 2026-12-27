// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowDraftDocument, WorkflowRule } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

vi.mock('../../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({
    data: [{ id: 'f1', name: 'Срок', type: 'date', bindings: null }],
  }),
}));
vi.mock('../../../../../shared/api/node-kinds.js', () => ({
  useNodeKinds: () => ({ data: [] }),
}));
vi.mock('../../../../../shared/registries/api/registries-api.js', () => ({
  useRegistries: () => ({ data: [] }),
}));
vi.mock('../panel/condition-query-editor.js', () => ({
  ConditionQueryRows: () => <div data-testid="condition-query-rows" />,
}));
vi.mock('../../../../../shared/ui/people-field.js', () => ({
  PeopleField: ({ ariaLabel }: { ariaLabel: string }) => <div aria-label={ariaLabel} />,
}));
vi.mock('../panel/use-step-lookups.js', () => ({
  // Справочники фраз шага тесту не нужны: правило без шагов.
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

import { RuleEditor } from './rule-editor.js';

const r = ui.automation.rulesUi;
const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';

const doc = {
  stages: [
    { id: S1, name: 'В работе' },
    { id: S2, name: 'Готово' },
  ],
  transitions: [],
} as unknown as WorkflowDraftDocument;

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
  const onChange = vi.fn();
  render(
    <RuleEditor
      rule={rule(patch)}
      document={doc}
      category="task"
      typeId="00000000-0000-4000-8000-0000000000c1"
      readOnly={readOnly}
      onChange={onChange}
    />,
  );
  return { onChange };
}

/** Меню Radix открывается с клавиатуры (jsdom не даёт pointer-событий). */
const openMenu = (name: string) =>
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' });

afterEach(cleanup);

describe('настройка правила процесса (#448)', () => {
  it('«Срабатывать и на изменения от кнопок и правил» переключается', () => {
    const { onChange } = renderEditor();

    const toggle = screen.getByRole('switch', { name: new RegExp(r.onAutomation) });
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith({ onAutomation: true });
  });

  it('условие по записям добавляется: «Если → Добавить условие»', () => {
    const { onChange } = renderEditor();

    // Пустое «Если» объяснено: без условий правило срабатывает на каждое событие.
    expect(screen.getByText(r.conditionsEmpty)).toBeTruthy();

    openMenu(r.addCondition);
    fireEvent.click(screen.getByRole('menuitem', { name: r.conditionRecords }));

    expect(onChange).toHaveBeenCalledWith({
      conditions: [
        { kind: 'records', query: { subject: { kind: 'self' }, where: [], quantifier: 'all' } },
      ],
    });
  });

  it('событие «Статус достигнут» показывает выбор статуса документа', () => {
    renderEditor({ event: { kind: 'stage_reached', stageId: S2 } });

    const stage = screen.getByRole('combobox', { name: r.events.stage_reached });
    expect(stage.textContent).toContain('Готово');
  });

  it('только просмотр: тумблеры и добавление условия недоступны', () => {
    renderEditor({}, true);

    expect(
      (screen.getByRole('switch', { name: new RegExp(r.onAutomation) }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.queryByRole('button', { name: r.addCondition })).toBeNull();
  });

  it('W1-08-7 (#1920): добавленное условие по записям (records) удаляется кнопкой удаления', () => {
    const { onChange } = renderEditor({
      conditions: [
        { kind: 'records', query: { subject: { kind: 'self' }, where: [], quantifier: 'all' } },
      ],
    });
    expect(screen.getByTestId('condition-query-rows')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.automation.settings.removeRule }));
    expect(onChange).toHaveBeenCalledWith({ conditions: [] });
  });
});
