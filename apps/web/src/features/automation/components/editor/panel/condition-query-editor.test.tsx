// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConditionQuery, ProcessCategory } from '@nodus/contracts';
import { customFieldKey, ui } from '@nodus/contracts';

const NODE_FIELD = '00000000-0000-4000-8000-0000000000f1';
const TASK_FIELD = '00000000-0000-4000-8000-0000000000f2';
const NODE_KIND = '00000000-0000-4000-8000-0000000000c1';
const TYPE_1 = '00000000-0000-4000-8000-0000000000a1';

const state = vi.hoisted(() => ({
  definitions: [] as unknown[],
  nodeKinds: [
    { id: '00000000-0000-4000-8000-0000000000c1', name: 'Комплект', archivedAt: null },
  ] as { id: string; name: string; archivedAt: string | null }[],
}));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  // Стадии чужих типов тесту не нужны: запросы не уходят.
  useQueries: () => [],
}));
vi.mock('../../../../../shared/api/node-kinds.js', () => ({
  useNodeKinds: () => ({ data: state.nodeKinds }),
}));
vi.mock('../../../../../shared/api/projects-list.js', () => ({
  useProjectTypes: () => ({ data: [] }),
}));
vi.mock('../../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: state.definitions }),
}));
vi.mock('../../../api/automation-api.js', () => ({
  useProcessTypes: () => ({
    data: [
      {
        id: '00000000-0000-4000-8000-0000000000a1',
        name: 'Стандартный',
        workflowId: 'wf-1',
        category: 'task',
        archivedAt: null,
      },
    ],
  }),
}));

import { ConditionQueryRows } from './condition-query-editor.js';

/** Конструктор общей выборки (#635): «Какие записи → Где → Сколько»;
 *  субъекты сужены шагом, атрибуты — видом записей выборки. */

const t = ui.automation.condition;
const s = ui.automation.settings;

const REF_FIELDS = [
  {
    id: '00000000-0000-4000-8000-0000000000f1',
    name: 'Папка по ссылке',
    type: 'node',
    bindings: {
      processTypeIds: ['00000000-0000-4000-8000-0000000000a1'],
      projectTypeIds: [],
      nodeKindIds: [],
    },
  },
  {
    id: '00000000-0000-4000-8000-0000000000f2',
    name: 'Связанная задача',
    type: 'task',
    bindings: {
      processTypeIds: ['00000000-0000-4000-8000-0000000000a1'],
      projectTypeIds: [],
      nodeKindIds: [],
    },
  },
];

const query = (patch: Partial<ConditionQuery> = {}): ConditionQuery =>
  ({ subject: { kind: 'self' }, where: [], quantifier: 'all', ...patch }) as ConditionQuery;

function renderQuery(
  initial: ConditionQuery,
  options: {
    subjects?: readonly string[];
    hideQuantifier?: boolean;
    category?: ProcessCategory;
  } = {},
) {
  const calls: ConditionQuery[] = [];
  function Harness() {
    const [current, setCurrent] = useState(initial);
    return (
      <ConditionQueryRows
        query={current}
        category={options.category ?? 'task'}
        typeId={TYPE_1}
        readOnly={false}
        subjects={options.subjects as never}
        hideQuantifier={options.hideQuantifier}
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

const choose = (label: string, option: string) => {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  fireEvent.click(screen.getByRole('option', { name: option }));
};

beforeEach(() => {
  state.definitions = REF_FIELDS;
  state.nodeKinds = [{ id: NODE_KIND, name: 'Комплект', archivedAt: null }];
});
afterEach(cleanup);

describe('выборка шага: субъект и «сколько» (#635)', () => {
  it('пусто: «эта запись», все записи и подсказка пустых условий', () => {
    const { calls } = renderQuery(query());

    expect(screen.getByRole('combobox', { name: t.subject }).textContent).toBe(t.subjects.self);
    expect(screen.getByText(s.rowWhereEmpty)).toBeTruthy();
    expect(screen.getByRole('combobox', { name: t.quantifier }).textContent).toBe(
      t.quantifiers.all,
    );

    choose(t.quantifier, t.quantifiers.any);
    expect(calls.at(-1)).toMatchObject({ quantifier: 'any' });
  });

  it('связанные задачи: заготовка связи и правка направления', () => {
    const { calls } = renderQuery(query());

    choose(t.subject, t.subjects.relations);
    expect(calls.at(-1)?.subject).toEqual({
      kind: 'relations',
      relation: 'relates',
      direction: 'both',
    });

    expect(screen.getByRole('combobox', { name: t.subjectRelation })).toBeTruthy();
    choose(t.subjectDirection, t.subjectDirections.in);
    expect(calls.at(-1)?.subject).toEqual({
      kind: 'relations',
      relation: 'relates',
      direction: 'in',
    });
  });

  it('работы в папках типа: первый вид папки подставляется', () => {
    const { calls } = renderQuery(query());

    choose(t.subject, t.subjects.folder_type_tasks);
    expect(calls.at(-1)?.subject).toEqual({ kind: 'folder_type_tasks', folderTypeId: NODE_KIND });
    expect(screen.getByRole('combobox', { name: t.subjectFolderType }).textContent).toBe(
      'Комплект',
    );
  });

  it('записи по ссылке: первый атрибут-ссылка и сброс условий чужого вида', () => {
    const { calls } = renderQuery(query({ where: [{ kind: 'system_state', state: 'active' }] }));

    choose(t.subject, t.subjects.ref_field);

    expect(calls.at(-1)).toEqual({
      subject: { kind: 'ref_field', field: customFieldKey(NODE_FIELD) },
      // Вид записей сменился (папки): условия по задачам к ним не подходят.
      where: [],
      quantifier: 'all',
    });
    expect(screen.getByRole('combobox', { name: t.subjectField }).textContent).toBe(
      'Папка по ссылке',
    );
  });

  it('записи по ссылке: смена атрибута-ссылки меняет вид записей выборки', () => {
    const { calls } = renderQuery(
      query({ subject: { kind: 'ref_field', field: customFieldKey(NODE_FIELD) } }),
    );

    choose(t.subjectField, 'Связанная задача');
    // Папки → задачи: условия прежнего вида записей не переносятся.
    expect(calls.at(-1)).toEqual({
      subject: { kind: 'ref_field', field: customFieldKey(TASK_FIELD) },
      where: [],
      quantifier: 'all',
    });
  });

  it('нет атрибутов-ссылок: «по ссылке из поля» недоступно с подсказкой', () => {
    state.definitions = [{ id: NODE_FIELD, name: 'Текст', type: 'text', bindings: null }];
    renderQuery(query());

    fireEvent.click(screen.getByRole('combobox', { name: t.subject }));
    const option = screen
      .getAllByRole('option')
      .find((item) => item.textContent === t.subjects.ref_field);
    expect(option?.getAttribute('aria-disabled')).toBe('true');
    expect(option?.getAttribute('title')).toBe(t.subjectNoRefFields);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  });

  it('сужение субъектов шагом: только то, что шаг умеет менять', () => {
    renderQuery(query(), { subjects: ['self', 'subtasks'] });

    fireEvent.click(screen.getByRole('combobox', { name: t.subject }));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      t.subjects.self,
      t.subjects.subtasks,
    ]);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  });

  it('выборка шага не спрашивает «сколько»: шаг берёт все подошедшие', () => {
    renderQuery(query(), { hideQuantifier: true });

    expect(screen.queryByRole('combobox', { name: t.quantifier })).toBeNull();
    expect(screen.getByRole('combobox', { name: t.subject })).toBeTruthy();
  });

  it('при пустых видах папок субъект folder_type_tasks недоступен', () => {
    state.nodeKinds = [];
    renderQuery(query());

    fireEvent.click(screen.getByRole('combobox', { name: t.subject }));
    const option = screen
      .getAllByRole('option')
      .find((item) => item.textContent === t.subjects.folder_type_tasks);
    expect(option?.getAttribute('aria-disabled')).toBe('true');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  });
});
