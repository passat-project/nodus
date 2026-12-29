import { describe, expect, it } from 'vitest';
import type { AuthUser, FilterGroup, TaskStagesQuery } from '@nodus/contracts';

import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import {
  buildStageFlagIndex,
  type ListCfDef,
  type StageFlagIndex,
} from '../../../core/lists/list-ext-sql.js';
import type { ResolvedActorResult } from '../../../core/ports/filter-actor-resolver.port.js';
import type { Viewer } from '../access/task-visibility.js';
import { taskFilterSqlSpec, taskStagesBaseWhereSql } from './task-filter-sql.js';

/** Фиктивные UUID для пользователей, стадий, типов и проектов. */
const U1 = '00000000-0000-4000-8000-000000000101';
const U2 = '00000000-0000-4000-8000-000000000102';
const STAGE_1 = '00000000-0000-4000-8000-000000000201';
const STAGE_2 = '00000000-0000-4000-8000-000000000202';
const WF_1 = '00000000-0000-4000-8000-000000000301';
const TYPE_1 = '00000000-0000-4000-8000-000000000401';
const PROJ_1 = '00000000-0000-4000-8000-000000000501';
const FOLDER_1 = '00000000-0000-4000-8000-000000000601';
const DEPT_1 = '00000000-0000-4000-8000-000000000701';
const TASK_1 = '00000000-0000-4000-8000-000000000801';

/** Карта кастомных полей и таблица развёрнутых актёров для тестов SQL-генератора. */
const emptyDefs = new Map<string, ListCfDef>();
const resolved: ResolvedActorResult = {
  userIdsByToken: new Map([
    ['me', [U1]],
    [`dept:${DEPT_1}:1`, [U1, U2]],
  ]),
  deptIdsByToken: new Map(),
};

/** Индекс стадий с итогом success/cancelled и флагом выдачи результата. */
const filledStages: StageFlagIndex = buildStageFlagIndex([
  {
    id: STAGE_1,
    workflowId: WF_1,
    sortOrder: 1,
    systemState: 'closed',
    outcome: 'success',
    resultIssued: true,
  },
  {
    id: STAGE_2,
    workflowId: WF_1,
    sortOrder: 2,
    systemState: 'active',
    outcome: null,
    resultIssued: false,
  },
]);
const emptyStages: StageFlagIndex = buildStageFlagIndex([]);
const now = new Date('2026-12-15T10:00:00.000Z');

describe('taskFilterSqlSpec (#1319)', () => {
  it('строит SQL для всех системных полей (stage, priority, actor, даты, текст, число, ссылки)', () => {
    const spec = taskFilterSqlSpec(emptyDefs, filledStages);
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'stage', op: 'eq', value: STAGE_1 },
        { kind: 'rule', field: 'priority', op: 'in', value: ['high', 'normal'] },
        { kind: 'rule', field: 'assignee', op: 'eq', value: { kind: 'me' } },
        {
          kind: 'rule',
          field: 'creator',
          op: 'not_in',
          value: [{ kind: 'department', id: DEPT_1, includeSubdepartments: true }],
        },
        { kind: 'rule', field: 'decidedBy', op: 'eq', value: U2 },
        { kind: 'rule', field: 'deadline', op: 'date_relative', value: { preset: 'today' } },
        {
          kind: 'rule',
          field: 'completedAt',
          op: 'between',
          value: { from: '2026-12-01', to: '2026-12-15' },
        },
        { kind: 'rule', field: 'createdAt', op: 'empty' },
        { kind: 'rule', field: 'decidedAt', op: 'not_empty' },
        { kind: 'rule', field: 'systemState', op: 'ne', value: 'closed' },
        { kind: 'rule', field: 'title', op: 'contains', value: 'Акт' },
        { kind: 'rule', field: 'number', op: 'between', value: { from: 10, to: 99 } },
        { kind: 'rule', field: 'type', op: 'eq', value: TYPE_1 },
        { kind: 'rule', field: 'project', op: 'eq', value: PROJ_1 },
        { kind: 'rule', field: 'folder', op: 'eq', value: FOLDER_1 },
      ],
    };

    const sql = filterTreeSql(tree, spec, resolved, now);
    expect(sql.sql).toContain('t.stage_id');
    expect(sql.sql).toContain('t.priority');
    expect(sql.sql).toContain('t.assignee_id = ANY(');
    expect(sql.sql).toContain('t.creator_id IS NULL OR NOT');
    expect(sql.sql).toContain('d.decided_by = ANY(');
    expect(sql.sql).toContain('t.deadline >=');
    expect(sql.sql).toContain('t.completed_at >=');
    expect(sql.sql).toContain('t.created_at IS NULL');
    expect(sql.sql).toContain('d.decided_at IS NOT NULL');
    expect(sql.sql).toContain('t.system_state');
    expect(sql.sql).toContain('t.title ILIKE');
    expect(sql.sql).toContain('t.number >= ');
    expect(sql.sql).toContain('t.type_id');
    expect(sql.sql).toContain('t.project_id');
    expect(sql.sql).toContain('t.node_id');
  });

  it('строит SQL для участников coexecutor/observer (empty, not_empty, eq/in, ne/not_in, пустые актёры)', () => {
    const spec = taskFilterSqlSpec(emptyDefs, filledStages);
    const rulesSql = (items: FilterGroup['items']) =>
      filterTreeSql({ kind: 'group', logic: 'and', items }, spec, resolved, now).sql;

    expect(rulesSql([{ kind: 'rule', field: 'coexecutor', op: 'empty' }])).toContain(
      'NOT EXISTS (',
    );
    expect(rulesSql([{ kind: 'rule', field: 'observer', op: 'not_empty' }])).toContain('EXISTS (');
    const inSql = rulesSql([
      { kind: 'rule', field: 'coexecutor', op: 'in', value: [{ kind: 'me' }] },
      { kind: 'rule', field: 'observer', op: 'ne', value: U2 },
    ]);
    expect(inSql).toContain('tp.role =');
    expect(inSql).toContain('NOT EXISTS');

    // Пустой результат разворачивания актёров и неподдерживаемый оператор
    expect(
      rulesSql([{ kind: 'rule', field: 'coexecutor', op: 'eq', value: { kind: 'role', id: U1 } }]),
    ).toBe('(false)');
    expect(
      rulesSql([
        { kind: 'rule', field: 'observer', op: 'not_in', value: { kind: 'role', id: U1 } },
      ]),
    ).toBe('(true)');
    expect(rulesSql([{ kind: 'rule', field: 'coexecutor', op: 'contains', value: 'x' }])).toBe(
      '(false)',
    );
  });

  it('строит SQL для поля awaiting (#2018: empty, not_empty, eq/in, ne/not_in, пустые актёры)', () => {
    const spec = taskFilterSqlSpec(emptyDefs, filledStages);
    const rulesSql = (items: FilterGroup['items']) =>
      filterTreeSql({ kind: 'group', logic: 'and', items }, spec, resolved, now).sql;

    expect(rulesSql([{ kind: 'rule', field: 'awaiting', op: 'empty' }])).toContain('NOT EXISTS (');
    expect(rulesSql([{ kind: 'rule', field: 'awaiting', op: 'not_empty' }])).toContain(
      'FROM task_action_holders',
    );
    const eqSql = rulesSql([{ kind: 'rule', field: 'awaiting', op: 'eq', value: { kind: 'me' } }]);
    expect(eqSql).toContain('FROM task_action_holders');
    expect(eqSql).toContain('h.user_id = ANY(');

    const neSql = rulesSql([{ kind: 'rule', field: 'awaiting', op: 'ne', value: U2 }]);
    expect(neSql).toContain('NOT EXISTS');
    expect(neSql).toContain('task_action_holders');

    expect(
      rulesSql([{ kind: 'rule', field: 'awaiting', op: 'in', value: { kind: 'role', id: U1 } }]),
    ).toBe('(false)');
    expect(
      rulesSql([
        { kind: 'rule', field: 'awaiting', op: 'not_in', value: { kind: 'role', id: U1 } },
      ]),
    ).toBe('(true)');
    expect(rulesSql([{ kind: 'rule', field: 'awaiting', op: 'contains', value: 'x' }])).toBe(
      '(false)',
    );
  });

  it('строит SQL для outcome и resultIssued с заполненным и пустым StageFlagIndex', () => {
    const filledSpec = taskFilterSqlSpec(emptyDefs, filledStages);
    const emptySpec = taskFilterSqlSpec(emptyDefs, emptyStages);
    const run = (spec: ReturnType<typeof taskFilterSqlSpec>, items: FilterGroup['items']) =>
      filterTreeSql({ kind: 'group', logic: 'and', items }, spec, resolved, now);

    expect(run(filledSpec, [{ kind: 'rule', field: 'outcome', op: 'empty' }]).sql).toContain(
      "t.system_state <> 'closed'",
    );
    expect(run(filledSpec, [{ kind: 'rule', field: 'outcome', op: 'not_empty' }]).sql).toContain(
      "t.system_state = 'closed'",
    );
    const outEq = run(filledSpec, [{ kind: 'rule', field: 'outcome', op: 'eq', value: 'success' }]);
    expect(outEq.sql).toContain('t.stage_id = ANY(');
    expect(outEq.values).toContainEqual([STAGE_1]);

    expect(
      run(filledSpec, [{ kind: 'rule', field: 'outcome', op: 'not_in', value: ['success'] }]).sql,
    ).toContain('NOT (t.stage_id = ANY(');
    expect(
      run(emptySpec, [{ kind: 'rule', field: 'outcome', op: 'in', value: ['success'] }]).sql,
    ).toBe('(false)');
    expect(
      run(emptySpec, [{ kind: 'rule', field: 'outcome', op: 'ne', value: 'success' }]).sql,
    ).toBe('(true)');
    expect(
      run(filledSpec, [{ kind: 'rule', field: 'outcome', op: 'contains', value: 'ok' }]).sql,
    ).toBe('(false)');
    expect(run(filledSpec, [{ kind: 'rule', field: 'outcome', op: 'eq', value: 123 }]).sql).toBe(
      '(false)',
    );

    // resultIssued: filled и empty StageFlagIndex
    expect(run(filledSpec, [{ kind: 'rule', field: 'resultIssued', op: 'empty' }]).sql).toContain(
      'NOT (t.stage_id = ANY(',
    );
    expect(
      run(filledSpec, [{ kind: 'rule', field: 'resultIssued', op: 'not_empty' }]).sql,
    ).toContain('t.stage_id = ANY(');
    expect(
      run(filledSpec, [{ kind: 'rule', field: 'resultIssued', op: 'eq', value: false }]).sql,
    ).toContain('NOT');
    expect(
      run(filledSpec, [{ kind: 'rule', field: 'resultIssued', op: 'ne', value: false }]).sql,
    ).toContain('t.stage_id = ANY(');
    expect(
      run(filledSpec, [{ kind: 'rule', field: 'resultIssued', op: 'ne', value: true }]).sql,
    ).toContain('NOT');
    expect(
      run(emptySpec, [{ kind: 'rule', field: 'resultIssued', op: 'eq', value: true }]).sql,
    ).toBe('(false)');
    expect(run(filledSpec, [{ kind: 'rule', field: 'resultIssued', op: 'gt', value: 1 }]).sql).toBe(
      '(false)',
    );
    for (const field of ['coexecutor', 'observer'] as const) {
      expect(() =>
        run(filledSpec, [{ kind: 'rule', field, op: 'eq', value: 'not-a-uuid' }]),
      ).toThrow();
    }
  });
});

describe('taskStagesBaseWhereSql (#1319)', () => {
  const user = { id: U1, permissions: [] } as unknown as AuthUser;
  const baseViewer: Viewer = {
    id: U1,
    permissions: [],
    subordinateIds: [],
    visibleProjectIds: [PROJ_1],
    hiddenProjectIds: [],
    deciderTaskIds: [TASK_1],
  };

  it('строит базовые условия для my_actions, my_overdue, all_mine и all', () => {
    const qActions = { scope: 'mine', mode: 'my_actions', limit: 50 } as TaskStagesQuery;
    const actionsSql = taskStagesBaseWhereSql(user, baseViewer, qActions, now)
      .map((s) => s.sql)
      .join(' ');
    expect(actionsSql).toContain('task_action_holders');

    const qOverdue = { scope: 'mine', mode: 'my_overdue', limit: 50 } as TaskStagesQuery;
    const overdueSql = taskStagesBaseWhereSql(user, baseViewer, qOverdue, now)
      .map((s) => s.sql)
      .join(' ');
    expect(overdueSql).toContain('t.deadline <');

    const qAllMine = { scope: 'mine', mode: 'all_mine', limit: 50 } as TaskStagesQuery;
    const allMineSql = taskStagesBaseWhereSql(user, baseViewer, qAllMine, now)
      .map((s) => s.sql)
      .join(' ');
    expect(allMineSql).toContain('task_action_holders');

    const qAll = {
      scope: 'mine',
      mode: 'all',
      typeId: TYPE_1,
      projectId: PROJ_1,
      recentClosedDays: 14,
      limit: 50,
    } as TaskStagesQuery;
    const allSql = taskStagesBaseWhereSql(user, baseViewer, qAll, now)
      .map((s) => s.sql)
      .join(' ');
    expect(allSql).toContain('t.type_id =');
    expect(allSql).toContain('t.project_id =');
    expect(allSql).toContain('t.completed_at >=');

    const qUnread = { scope: 'mine', mode: 'my_unread', limit: 50 } as TaskStagesQuery;
    const unreadEmptySql = taskStagesBaseWhereSql(user, baseViewer, qUnread, now, [])
      .map((s) => s.sql)
      .join(' ');
    expect(unreadEmptySql).toContain('FALSE');

    const unreadFilledSql = taskStagesBaseWhereSql(user, baseViewer, qUnread, now, [TASK_1])
      .map((s) => s.sql)
      .join(' ');
    expect(unreadFilledSql).toContain("t.system_state <> 'closed'");
    expect(unreadFilledSql).toContain('t.id = ANY(');
  });

  it('обрабатывает все роли (decider с пустым/непустым списком, assignee, creator, coexecutor, observer)', () => {
    const deciderEmpty = taskStagesBaseWhereSql(
      user,
      { ...baseViewer, deciderTaskIds: undefined },
      { scope: 'mine', role: 'decider', limit: 50 } as TaskStagesQuery,
      now,
    );
    expect(deciderEmpty.map((s) => s.sql).join(' ')).toContain('FALSE');

    const deciderFilled = taskStagesBaseWhereSql(
      user,
      baseViewer,
      { scope: 'mine', role: 'decider', limit: 50 } as TaskStagesQuery,
      now,
    );
    expect(deciderFilled.map((s) => s.sql).join(' ')).toContain('t.id = ANY(');

    for (const role of ['assignee', 'creator', 'coexecutor', 'observer'] as const) {
      const res = taskStagesBaseWhereSql(
        user,
        baseViewer,
        { scope: 'mine', mode: 'all_mine', role, limit: 50 } as TaskStagesQuery,
        now,
      );
      expect(res.length).toBeGreaterThanOrEqual(2);
    }
  });
});
