// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_GATE_OVERRIDE,
  ui,
  type ConditionPredicate,
  type CustomFieldDefinition,
  type FolderActionCondition,
  type FolderActionValidator,
  type NodeKind,
  type ProcessType,
} from '@nodus/contracts';

import { PredicateListEditor } from './predicate-list-editor.js';
import { FolderConditionsSection, FolderValidatorsSection } from './folder-rules-editor.js';

vi.mock('../custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({
    data: [
      {
        id: 'cf-1',
        name: 'Код',
        type: 'text',
        number: 1,
        settings: {},
        bindings: { registryIds: ['reg-1'], nodeKindIds: [], processTypeIds: [] },
      },
    ],
  }),
}));

vi.mock('../ui/people-field.js', () => ({
  PeopleField: ({ onToggle }: { onToggle: (id: string) => void }) => (
    <button type="button" onClick={() => onToggle('user-1')}>
      pick-person
    </button>
  ),
}));

const CF_DEFS = [
  {
    id: 'cf-1',
    name: 'Код',
    type: 'text',
    number: 1,
    settings: {},
    bindings: { registryIds: ['reg-1'], nodeKindIds: [], processTypeIds: [] },
  },
] as unknown as CustomFieldDefinition[];

const TASK_TYPES = [{ id: 't1', name: 'Разработка', workflowId: '' }] as unknown as ProcessType[];

const NODE_KINDS = [{ id: 'k1', name: 'Том' }] as unknown as NodeKind[];
const REGISTRIES = [{ id: 'reg-1', name: 'Реестр' }];

function wrap(uiNode: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{uiNode}</QueryClientProvider>);
}

describe('Конструктор условий и проверок типа папки (#865)', () => {
  afterEach(() => cleanup());

  it('PredicateListEditor отображает и удаляет предикаты разных видов', () => {
    const onChange = vi.fn();
    const predicates: ConditionPredicate[] = [
      { kind: 'type_is', typeId: 't1' },
      { kind: 'system_state', state: 'active' },
      { kind: 'outcome', outcome: 'success' },
      { kind: 'result_issued' },
      { kind: 'field', field: 'cf.cf-1', op: 'filled' },
    ];
    wrap(
      <PredicateListEditor
        predicates={predicates}
        targetModule="task"
        definitions={CF_DEFS}
        taskTypes={TASK_TYPES}
        readOnly={false}
        onChange={onChange}
      />,
    );

    const removeButtons = screen.getAllByLabelText(ui.automation.settings.removeRule);
    expect(removeButtons).toHaveLength(5);
    fireEvent.click(removeButtons[0]!);
    expect(onChange).toHaveBeenCalledWith(predicates.slice(1));
  });

  it('FolderConditionsSection и FolderValidatorsSection редактируют и удаляют правила', () => {
    const onCondChange = vi.fn();
    const conditions: FolderActionCondition[] = [
      {
        kind: 'records',
        query: { subject: { kind: 'folder_tasks' }, where: [], quantifier: 'any' },
      },
      { kind: 'formula', formula: { kind: 'literal', value: true } },
    ];
    wrap(
      <FolderConditionsSection
        conditions={conditions}
        nodeDefinitions={CF_DEFS}
        nodeKinds={NODE_KINDS}
        taskTypes={TASK_TYPES}
        registries={REGISTRIES}
        readOnly={false}
        onChange={onCondChange}
      />,
    );
    expect(screen.getByText(ui.automation.settings.kindRecordsCondition)).toBeTruthy();
    expect(screen.getByText(ui.automation.settings.kindFormulaCondition)).toBeTruthy();
    fireEvent.click(screen.getAllByLabelText(ui.automation.settings.removeRule)[0]!);
    expect(onCondChange).toHaveBeenCalledWith([conditions[1]]);

    cleanup();

    const onValChange = vi.fn();
    const validators: FolderActionValidator[] = [
      {
        kind: 'records',
        title: 'Нет выданных задач',
        query: {
          subject: { kind: 'registry_rows', registryId: 'reg-1', scope: 'folder' },
          where: [],
          quantifier: 'any',
        },
        override: { ...DEFAULT_GATE_OVERRIDE, extraUserIds: [] },
      },
    ];
    wrap(
      <FolderValidatorsSection
        validators={validators}
        nodeDefinitions={CF_DEFS}
        nodeKinds={NODE_KINDS}
        taskTypes={TASK_TYPES}
        registries={REGISTRIES}
        readOnly={false}
        onChange={onValChange}
      />,
    );

    fireEvent.change(screen.getByLabelText(ui.automation.condition.checkTitle), {
      target: { value: 'Нужна задача' },
    });
    expect(onValChange).toHaveBeenCalledWith([expect.objectContaining({ title: 'Нужна задача' })]);

    // Тестируем выбор сотрудника в обходе и запрет обхода.
    fireEvent.click(screen.getByText('pick-person'));
    expect(onValChange).toHaveBeenLastCalledWith([
      expect.objectContaining({
        override: expect.objectContaining({ extraUserIds: ['user-1'] }),
      }),
    ]);

    fireEvent.click(screen.getByRole('switch'));
    expect(onValChange).toHaveBeenLastCalledWith([
      expect.objectContaining({
        override: expect.objectContaining({ mode: 'forbidden', extraUserIds: [] }),
      }),
    ]);
  });
});
