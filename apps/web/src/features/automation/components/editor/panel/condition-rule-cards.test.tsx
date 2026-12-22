// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkWorkflowDocument, ui } from '@nodus/contracts';

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  // Стадии маршрутов чужих типов тесту не нужны: запросы не уходят.
  useQueries: () => [],
}));
vi.mock('../../../../../shared/api/users-list.js', () => ({
  useUsersList: () => ({
    data: { items: [{ id: 'u1', displayName: 'Иванов', status: 'active' }] },
  }),
  useActiveUsersList: () => ({
    data: { items: [{ id: 'u1', displayName: 'Иванов', status: 'active' }] },
  }),
}));
vi.mock('../../../../../shared/api/node-kinds.js', () => ({
  useNodeKinds: () => ({
    data: [{ id: 'nk1', name: 'Комплект', archivedAt: null }],
  }),
}));
vi.mock('../../../../../shared/api/projects-list.js', () => ({
  useProjectTypes: () => ({ data: [] }),
}));
/** Атрибуты по виду записей: у задач — ссылка на папку, у проекта — свой. */
const DEFINITIONS = vi.hoisted((): Record<string, unknown[]> => ({
  task: [{ id: 'f1', name: 'Комплект по ссылке', type: 'node', bindings: null }],
  letter: [{ id: 'f1', name: 'Комплект по ссылке', type: 'node', bindings: null }],
  project: [{ id: 'p1', name: 'Сметная документация', type: 'bool', bindings: null }],
  node: [{ id: 'n1', name: 'Марка', type: 'text', bindings: null }],
}));
vi.mock('../../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: (module?: string) => ({ data: DEFINITIONS[module ?? 'task'] ?? [] }),
}));
vi.mock('../../../../../shared/custom-fields/value-editor.js', () => ({
  CustomFieldEditor: () => <input aria-label="значение" />,
}));
vi.mock('../../../../../shared/ui/people-picker.js', () => ({
  PeoplePicker: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../api/automation-api.js', () => ({
  useProcessTypes: () => ({
    data: [
      { id: 'ty1', name: 'Стандартный', workflowId: 'wf1', category: 'task', archivedAt: null },
      {
        id: 'ty2',
        name: 'Исходящее письмо',
        workflowId: 'wf2',
        category: 'letter',
        archivedAt: null,
      },
    ],
  }),
}));

import { ChecksList, ShowConditionsList } from './condition-rule-cards.js';
import { emptyConditionQuery, newRecordsValidator } from '../../../model/condition-rules.js';
import type { Rules } from '../../../model/transition-rules.js';

afterEach(cleanup);

const t = ui.automation.condition;
const s = ui.automation.settings;

/** Правила с одним условием-выборкой: карточка редактора уже открыта. */
const rulesWithQuery = (extra: Partial<Rules> = {}): Rules => ({
  conditions: [{ kind: 'records', query: emptyConditionQuery() }],
  validators: [],
  steps: [],
  ...extra,
});

/** Меню Radix открывается с клавиатуры (jsdom не даёт pointer-событий). */
const openMenu = (name: string) =>
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' });

/** Список условий, который перерисовывает себя на каждую правку. */
function renderLive(initial: Rules, category: 'task' | 'letter' = 'task') {
  let rules = initial;
  const ui$ = () => (
    <ShowConditionsList
      rules={rules}
      category={category}
      readOnly={false}
      patch={(next) => {
        rules = next;
        view.rerender(ui$());
      }}
    />
  );
  const view = render(ui$());
  return { rules: () => rules };
}

describe('конструктор условий и проверок (#635, окно — #1076)', () => {
  it('у письма задачные субъекты не предлагаются', () => {
    renderLive(rulesWithQuery(), 'letter');
    fireEvent.click(screen.getByRole('combobox', { name: t.subject }));
    const names = screen.getAllByRole('option').map((option) => option.textContent);
    expect(names).toContain(t.subjects.self);
    expect(names).toContain(t.subjects.project_tasks);
    expect(names).not.toContain(t.subjects.subtasks);
    expect(names).not.toContain(t.subjects.parent_task);
    expect(names).not.toContain(t.subjects.folder_tasks);
    expect(names).not.toContain(t.subjects.folder_type_tasks);
  });

  it('статус записи выбирается только после типа', () => {
    renderLive(rulesWithQuery());
    openMenu(s.addPredicate);
    const stage = screen.getByRole('menuitem', { name: t.predicates.stage_is });
    // Без «Тип записи» в той же выборке статус недоступен (грамматика публикации).
    expect(stage.getAttribute('data-disabled')).not.toBeNull();
  });

  it('«Сам проект»: предикаты маршрута и атрибуты проекта (без «Результат выдан»), условия задач сброшены', () => {
    const live = renderLive(
      rulesWithQuery({
        conditions: [
          {
            kind: 'records',
            query: { ...emptyConditionQuery(), where: [{ kind: 'system_state', state: 'active' }] },
          },
        ],
      }),
    );
    fireEvent.click(screen.getByRole('combobox', { name: t.subject }));
    fireEvent.click(screen.getByRole('option', { name: t.subjects.project }));
    const query = (live.rules().conditions[0] as { query: { where: unknown[] } }).query;
    expect(query.where).toEqual([]);
    openMenu(s.addPredicate);
    const items = screen.getAllByRole('menuitem').map((item) => item.textContent);
    expect(items).toEqual([
      t.predicates.type_is,
      t.predicates.type_in,
      t.predicates.field,
      t.predicates.stage_is,
      t.predicates.system_state,
      t.predicates.outcome,
    ]);
    fireEvent.click(screen.getByRole('menuitem', { name: t.predicates.field }));
    fireEvent.click(screen.getByRole('combobox', { name: t.predicateField }));
    expect(screen.getByRole('option', { name: 'Сметная документация' })).toBeTruthy();
  });

  it('папки проекта предлагают тип папки и «любой тип»', () => {
    renderLive(rulesWithQuery());
    fireEvent.click(screen.getByRole('combobox', { name: t.subject }));
    fireEvent.click(screen.getByRole('option', { name: t.subjects.project_folders }));
    fireEvent.click(screen.getByRole('combobox', { name: t.subjectFolderType }));
    const options = screen.getAllByRole('option').map((o) => o.textContent);
    expect(options).toContain('Комплект');
    expect(options).toContain(t.subjectFolderTypeAny);
  });

  it('пустые списки объясняют раздел', () => {
    const empty: Rules = { conditions: [], validators: [], steps: [] };
    render(
      <>
        <ShowConditionsList
          rules={empty}
          category="task"
          readOnly={false}
          patch={() => undefined}
        />
        <ChecksList rules={empty} category="task" readOnly={false} patch={() => undefined} />
      </>,
    );
    expect(screen.getByText(s.showConditionsEmpty)).toBeTruthy();
    expect(screen.getByText(s.customEmpty)).toBeTruthy();
  });

  it('подпись проверки обязательна: поле подсвечено, публикация отказывает', () => {
    const check = newRecordsValidator();
    check.title = '';
    render(
      <ChecksList
        rules={{ conditions: [], validators: [check], steps: [] }}
        category="task"
        readOnly={false}
        patch={() => undefined}
      />,
    );
    expect(screen.getByRole('textbox', { name: t.checkTitle }).getAttribute('aria-invalid')).toBe(
      'true',
    );
    const stage = {
      id: 's1',
      code: null,
      name: 'В работе',
      color: 'neutral',
      systemState: 'active',
      outcome: null,
      resultIssued: false,
      isInitial: true,
      sortOrder: 0,
    };
    const doc = {
      stages: [stage],
      transitions: [
        {
          id: 't1',
          code: null,
          name: 'Завершить',
          fromStageId: 's1',
          toStageId: 's1',
          display: 'primary',
          intent: 'action',
          sortOrder: 0,
          rules: { conditions: [], validators: [check], steps: [] },
          form: { enabled: false, sections: [] },
        },
      ],
    } as Parameters<typeof checkWorkflowDocument>[0];
    const problems = checkWorkflowDocument(doc, { category: 'task' });
    expect(problems.some((problem) => problem.code === 'condition_title_empty')).toBe(true);
  });

  it('обход запрещён: подсказка запрета, без сотрудников и роли', () => {
    const check = { ...newRecordsValidator(), title: 'Проверка' };
    check.override = { mode: 'forbidden', extraUserIds: [] };
    render(
      <ChecksList
        rules={{ conditions: [], validators: [check], steps: [] }}
        category="task"
        readOnly={false}
        patch={() => undefined}
      />,
    );
    expect(screen.getByText(t.overrideForbiddenHint)).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: t.overrideRole })).toBeNull();
    expect(screen.queryByRole('button', { name: t.overrideUsers })).toBeNull();
  });

  it('«Добавить проверку → По записям» пишет records-валидатор без подписи', () => {
    const patch = vi.fn();
    render(
      <ChecksList
        rules={{ conditions: [], validators: [], steps: [] }}
        category="task"
        readOnly={false}
        patch={patch}
      />,
    );
    openMenu(s.addCheck);
    fireEvent.click(screen.getByRole('menuitem', { name: s.addRecords }));
    expect(patch).toHaveBeenCalledTimes(1);
    const rules = patch.mock.calls[0]![0] as { validators: { kind: string; title: string }[] };
    expect(rules.validators[0]!.kind).toBe('records');
    expect(rules.validators[0]!.title).toBe('');
  });

  it('только просмотр: ни добавления, ни удаления', () => {
    render(
      <ShowConditionsList
        rules={rulesWithQuery()}
        category="task"
        readOnly
        patch={() => undefined}
      />,
    );
    expect(screen.queryByRole('button', { name: s.addCondition })).toBeNull();
    expect(screen.queryByRole('button', { name: s.removeRule })).toBeNull();
  });
});
