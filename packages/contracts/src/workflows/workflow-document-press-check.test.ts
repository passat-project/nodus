import { describe, expect, it } from 'vitest';

import { checkPressRules } from './workflow-document-press-check.js';
import type { WorkflowDraftTransition } from './workflow-document.schemas.js';

const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const FIELD = 'a0000000-0000-4000-8000-000000000001';

const base = (press: WorkflowDraftTransition['press']): WorkflowDraftTransition => ({
  id: 't1',
  code: null,
  name: 'Ознакомлен',
  fromStageId: S1,
  toStageId: S2,
  display: 'primary',
  intent: 'action',
  sortOrder: 0,
  rules: { conditions: [], validators: [], steps: [] },
  form: { enabled: false, sections: [] },
  press,
});

const press = (source: unknown, extra: Record<string, unknown> = {}) =>
  ({
    sources: [source],
    quorum: { kind: 'all' },
    order: 'parallel',
    excludeAuthor: true,
    ...extra,
  }) as never;

describe('checkPressRules (#434)', () => {
  it('задача с соисполнителями — без ошибок', () => {
    expect(checkPressRules([base(press({ kind: 'coexecutors' }))], { category: 'task' })).toEqual(
      [],
    );
  });

  it('письму сбор разрешён: роль письма, сотрудники и поле-сотрудник (#463)', () => {
    expect(
      checkPressRules(
        [
          base(
            press(
              { kind: 'role', roles: ['reader'] },
              {
                sources: [
                  { kind: 'role', roles: ['reader'] },
                  { kind: 'employees', userIds: ['00000000-0000-4000-8000-000000000010'] },
                  { kind: 'field', field: `cf.${FIELD}` },
                  { kind: 'all_employees' },
                ],
              },
            ),
          ),
        ],
        { category: 'letter', definitions: [{ id: FIELD, type: 'users' }] },
      ),
    ).toEqual([]);
  });

  it('источники задачи у письма — press_source_invalid (#463)', () => {
    const codes = checkPressRules([base(press({ kind: 'coexecutors' }))], {
      category: 'letter',
    }).map((problem) => problem.code);
    expect(codes).toContain('press_source_invalid');
    expect(codes).not.toContain('press_not_in_category');

    const both = checkPressRules(
      [
        base(
          press(null, {
            sources: [{ kind: 'coexecutors' }, { kind: 'assignee_and_coexecutors' }],
          }),
        ),
      ],
      { category: 'letter' },
    ).map((problem) => problem.code);
    expect(both.filter((code) => code === 'press_source_invalid')).toHaveLength(1);
  });

  it('категория без хоста сбора — press_not_in_category', () => {
    expect(
      checkPressRules([base(press({ kind: 'employees', userIds: [] }))], {
        category: 'folder' as never,
      }).map((problem) => problem.code),
    ).toContain('press_not_in_category');
  });

  it('письмо: сбор на стадии до регистрации — press_source_invalid (#463)', () => {
    const codes = checkPressRules([base(press({ kind: 'role', roles: ['reader'] }))], {
      category: 'letter',
      stages: [
        { id: S1, systemState: 'backlog' },
        { id: S2, systemState: 'active' },
      ],
    }).map((problem) => problem.code);
    expect(codes).toContain('press_source_invalid');

    // Та же кнопка из стадии после регистрации — ошибок нет.
    expect(
      checkPressRules([base(press({ kind: 'role', roles: ['reader'] }))], {
        category: 'letter',
        stages: [
          { id: S1, systemState: 'active' },
          { id: S2, systemState: 'active' },
        ],
      }),
    ).toEqual([]);
  });

  it('пустые источники запрещены', () => {
    expect(
      checkPressRules([base(press({ kind: 'coexecutors' }, { sources: [] }))], {
        category: 'task',
      }).map((problem) => problem.code),
    ).toContain('press_source_empty');
  });

  it('роль письма и поле-текст в источниках задачи — ошибки', () => {
    const codes = checkPressRules(
      [
        base(
          press(
            { kind: 'role', roles: ['addressee'] },
            {
              sources: [
                { kind: 'role', roles: ['addressee'] },
                { kind: 'field', field: `cf.${FIELD}` },
              ],
            },
          ),
        ),
      ],
      {
        category: 'task',
        definitions: [{ id: FIELD, type: 'text' }],
      },
    ).map((problem) => problem.code);
    expect(codes).toContain('press_role_not_in_category');
    expect(codes).toContain('press_field_not_user');
  });

  it('одна коллективная кнопка на статус и обычная кнопка-действие', () => {
    const second = { ...base(press({ kind: 'coexecutors' })), id: 't2' };
    const codes = checkPressRules([base(press({ kind: 'coexecutors' })), second], {
      category: 'task',
    }).map((problem) => problem.code);
    expect(codes.filter((code) => code === 'press_multiple_per_stage')).toHaveLength(2);

    const menu = { ...base(press({ kind: 'coexecutors' })), display: 'menu' as const };
    expect(checkPressRules([menu], { category: 'task' }).map((problem) => problem.code)).toContain(
      'press_button_invalid',
    );
  });
});
