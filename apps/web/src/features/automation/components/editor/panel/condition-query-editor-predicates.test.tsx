// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { ConditionQuery } from '@nodus/contracts';
import { CONDITION_LIMITS, customFieldKey, ui } from '@nodus/contracts';

const TYPE_1 = '00000000-0000-4000-8000-0000000000a1';
const TYPE_2 = '00000000-0000-4000-8000-0000000000a2';
const FIELD = '00000000-0000-4000-8000-0000000000f1';

const DEFAULT_TYPES = [
  {
    id: '00000000-0000-4000-8000-0000000000a1',
    name: 'Стандартный',
    workflowId: 'wf-1',
    category: 'task',
    archivedAt: null,
  },
  {
    id: '00000000-0000-4000-8000-0000000000a2',
    name: 'Срочный',
    workflowId: 'wf-2',
    category: 'task',
    archivedAt: null,
  },
  {
    id: '00000000-0000-4000-8000-0000000000a3',
    name: 'Письмо',
    workflowId: 'wf-3',
    category: 'letter',
    archivedAt: null,
  },
];

const state = vi.hoisted(() => ({
  definitions: [] as unknown[],
  stageQueryResult: [{ data: { document: { stages: [{ id: 'stage-1', name: 'В работе' }] } } }] as {
    data?: { document: { stages: { id: string; name: string }[] } };
  }[],
  processTypes: [] as unknown[],
}));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  // Маршрут типа из «Тип записи»: стадии для условия «Статус».
  useQueries: () => state.stageQueryResult,
}));
vi.mock('../../../../../shared/api/node-kinds.js', () => ({
  useNodeKinds: () => ({ data: [] }),
}));
vi.mock('../../../../../shared/api/projects-list.js', () => ({
  useProjectTypes: () => ({ data: [] }),
}));
vi.mock('../../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: state.definitions }),
}));
vi.mock('../../../api/automation-api.js', () => ({
  useProcessTypes: () => ({ data: state.processTypes }),
}));

import { ConditionQueryRows } from './condition-query-editor.js';

/** Условия «Где» конструктора выборки (#635): вид условия, его параметры,
 *  статус — по типу записи этой же выборки. */

const t = ui.automation.condition;
const s = ui.automation.settings;

const DEFINITIONS = [{ id: FIELD, name: 'Комплект', type: 'node', bindings: null }];

const query = (patch: Partial<ConditionQuery> = {}): ConditionQuery =>
  ({ subject: { kind: 'self' }, where: [], quantifier: 'all', ...patch }) as ConditionQuery;

function renderQuery(initial: ConditionQuery) {
  const calls: ConditionQuery[] = [];
  function Harness() {
    const [current, setCurrent] = useState(initial);
    return (
      <ConditionQueryRows
        query={current}
        category="task"
        typeId={TYPE_1}
        readOnly={false}
        onChange={(next) => {
          calls.push(next);
          setCurrent(next);
        }}
      />
    );
  }
  render(<Harness />);
  return { calls };
}

const openAdd = () =>
  fireEvent.keyDown(screen.getByRole('button', { name: s.addPredicate }), { key: 'Enter' });

const add = (kind: string) => {
  openAdd();
  fireEvent.click(screen.getByRole('menuitem', { name: kind }));
};

const choose = (label: string, option: string) => {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  fireEvent.click(screen.getByRole('option', { name: option }));
};

beforeEach(() => {
  state.definitions = DEFINITIONS;
  state.processTypes = DEFAULT_TYPES;
  state.stageQueryResult = [
    { data: { document: { stages: [{ id: 'stage-1', name: 'В работе' }] } } },
  ];
});
afterEach(cleanup);

describe('условия выборки (#635)', () => {
  it('«Тип записи»: первый живой тип вида и смена типа', () => {
    const { calls } = renderQuery(query());

    add(t.predicates.type_is);
    expect(calls.at(-1)?.where).toEqual([{ kind: 'type_is', typeId: TYPE_1 }]);

    // Смена типа: параметры статуса прежнего типа уходят (публикация).
    choose(t.predicates.type_is, 'Срочный');
    expect(calls.at(-1)?.where).toEqual([{ kind: 'type_is', typeId: TYPE_2 }]);
  });

  it('«Статус»: стадии берутся из маршрута типа этой выборки', () => {
    const { calls } = renderQuery(query({ where: [{ kind: 'type_is', typeId: TYPE_1 }] }));

    add(t.predicates.stage_is);
    expect(calls.at(-1)?.where).toEqual([
      { kind: 'type_is', typeId: TYPE_1 },
      { kind: 'stage_is', stageId: 'stage-1' },
    ]);
    expect(screen.getByRole('combobox', { name: t.predicates.stage_is }).textContent).toBe(
      'В работе',
    );
  });

  it('«Статус» без «Типа записи»: подсказка, пункт меню недоступен', () => {
    renderQuery(query({ where: [{ kind: 'stage_is', stageId: '' }] }));

    expect(screen.getByText(t.stageNeedsType)).toBeTruthy();
    openAdd();
    const item = screen
      .getAllByRole('menuitem')
      .find((menuItem) => menuItem.textContent === t.predicates.stage_is);
    expect(item?.getAttribute('aria-disabled')).toBe('true');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  });

  it('«Группа статуса» и «Итог»: заготовки и смена значения', () => {
    const { calls } = renderQuery(query());

    add(t.predicates.system_state);
    expect(calls.at(-1)?.where).toEqual([{ kind: 'system_state', state: 'active' }]);
    choose(t.predicates.system_state, ui.automation.bands.done);
    expect(calls.at(-1)?.where).toEqual([{ kind: 'system_state', state: 'done' }]);

    cleanup();
    const outcome = renderQuery(query());
    add(t.predicates.outcome);
    expect(outcome.calls.at(-1)?.where).toEqual([{ kind: 'outcome', outcome: 'success' }]);
    choose(t.predicates.outcome, ui.automation.outcomeRejected);
    expect(outcome.calls.at(-1)?.where).toEqual([{ kind: 'outcome', outcome: 'rejected' }]);
  });

  it('«Результат выдан» — условие без параметров', () => {
    const { calls } = renderQuery(query());

    add(t.predicates.result_issued);
    expect(calls.at(-1)?.where).toEqual([{ kind: 'result_issued' }]);
    expect(screen.getByText(ui.automation.resultIssuedHint)).toBeTruthy();
  });

  it('«Значение поля»: первый атрибут и оператор «заполнено»', () => {
    const { calls } = renderQuery(query());

    add(t.predicates.field);
    expect(calls.at(-1)?.where).toEqual([
      { kind: 'field', field: customFieldKey(FIELD), op: 'filled' },
    ]);
  });

  it('условие убирается по крестику', () => {
    const { calls } = renderQuery(query({ where: [{ kind: 'result_issued' }] }));

    fireEvent.click(screen.getByRole('button', { name: s.removePredicate }));
    expect(calls.at(-1)?.where).toEqual([]);
  });

  it('потолок условий: добавления нет', () => {
    renderQuery(
      query({
        where: Array.from({ length: CONDITION_LIMITS.predicates }, () => ({
          kind: 'result_issued' as const,
        })),
      }),
    );

    expect(screen.queryByRole('button', { name: s.addPredicate })).toBeNull();
  });

  it('нет атрибутов вида записей: «Значение поля» недоступно', () => {
    state.definitions = [];
    renderQuery(query());

    openAdd();
    const item = screen
      .getAllByRole('menuitem')
      .find((menuItem) => menuItem.textContent === t.predicates.field);
    expect(item?.getAttribute('aria-disabled')).toBe('true');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  });

  it('пока стадии типа не загружены, пункт «Статус» недоступен; при пустых типах недоступны type_is и type_in', () => {
    state.stageQueryResult = [{ data: undefined }];
    renderQuery(query({ where: [{ kind: 'type_is', typeId: TYPE_1 }] }));

    openAdd();
    const stageItem = screen
      .getAllByRole('menuitem')
      .find((menuItem) => menuItem.textContent === t.predicates.stage_is);
    expect(stageItem?.getAttribute('aria-disabled')).toBe('true');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

    cleanup();
    state.processTypes = [];
    renderQuery(query());

    openAdd();
    const typeIsItem = screen
      .getAllByRole('menuitem')
      .find((menuItem) => menuItem.textContent === t.predicates.type_is);
    const typeInItem = screen
      .getAllByRole('menuitem')
      .find((menuItem) => menuItem.textContent === t.predicates.type_in);
    expect(typeIsItem?.getAttribute('aria-disabled')).toBe('true');
    expect(typeInItem?.getAttribute('aria-disabled')).toBe('true');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  });
});
