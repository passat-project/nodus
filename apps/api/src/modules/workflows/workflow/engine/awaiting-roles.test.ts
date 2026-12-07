import { describe, expect, it } from 'vitest';

import { awaitingRoles, awaitingTargets } from './awaiting-roles.js';

const STAGE = 's1';
const transition = (over: Record<string, unknown>) =>
  ({
    id: 't',
    fromStageId: STAGE,
    intent: 'action',
    rules: { conditions: [{ kind: 'role_in', roles: ['addressee'] }], validators: [], steps: [] },
    ...over,
  }) as never;

describe('awaitingRoles (#463, ADR-0026)', () => {
  it('роли кнопок-действий текущего статуса — держатели', () => {
    expect(awaitingRoles([transition({})], STAGE)).toEqual(['addressee']);
  });

  it('служебная кнопка, другой статус и условие «право» держателя не дают', () => {
    const roles = awaitingRoles(
      [
        transition({ id: 'a', intent: 'service' }),
        transition({ id: 'b', fromStageId: 'other' }),
        transition({
          id: 'c',
          rules: {
            conditions: [{ kind: 'permission', permission: 'x' }],
            validators: [],
            steps: [],
          },
        }),
      ],
      STAGE,
    );
    expect(roles).toEqual([]);
  });

  it('коллективная кнопка — держатели по отметкам, не по роли', () => {
    expect(awaitingRoles([transition({ id: 'p' })], STAGE, new Set(['p']))).toEqual([]);
  });

  it('учитывает переходы «из любого», пустые условия → defaultActionRole, decider_in и action-действия (#438)', () => {
    const stages = [
      { id: STAGE, name: 'В работе', systemState: 'active' },
      { id: 's-done', name: 'Готово', systemState: 'closed' },
    ] as never[];
    const transitions = [
      // Переход «из любого» без условий → даёт assignee
      transition({
        id: 't-any',
        fromStageId: null,
        toStageId: 's-done',
        rules: { conditions: [], validators: [], steps: [] },
      }),
      // Переход с decider_in
      transition({
        id: 't-decider',
        fromStageId: STAGE,
        toStageId: 's-done',
        rules: {
          conditions: [{ kind: 'decider_in', source: { kind: 'manager_of', of: 'creator' } }],
          validators: [],
          steps: [],
        },
      }),
    ];
    const actions = [
      {
        id: 'a-act',
        stageId: STAGE,
        intent: 'action',
        rules: { conditions: [{ kind: 'role_in', roles: ['creator'] }], validators: [], steps: [] },
      },
      {
        id: 'a-svc',
        stageId: STAGE,
        intent: 'service',
        rules: {
          conditions: [{ kind: 'role_in', roles: ['observer'] }],
          validators: [],
          steps: [],
        },
      },
    ];

    const targets = awaitingTargets({ stages, transitions, actions: actions as never[] }, STAGE, {
      defaultActionRole: 'assignee',
    });
    expect(targets.roles).toEqual(['assignee', 'creator']);
    expect(targets.deciderSources).toEqual([{ kind: 'manager_of', of: 'creator' }]);

    // В финальном статусе «из любого» в closed и action «в любом» не дают держателей.
    const closedTargets = awaitingTargets(
      {
        stages,
        transitions: [
          transitions[0]!,
          // Даже если из финального статуса по ошибке задан action-переход («Возобновить»),
          // завершённая/отменённая запись не должна попадать в «Мои действия».
          transition({
            id: 't-reopen',
            fromStageId: 's-done',
            toStageId: STAGE,
            intent: 'action',
            rules: {
              conditions: [{ kind: 'role_in', roles: ['creator', 'assignee'] }],
              validators: [],
              steps: [],
            },
          }),
        ],
        actions: [{ ...actions[0]!, stageId: null } as never],
      },
      's-done',
      { defaultActionRole: 'assignee' },
    );
    expect(closedTargets).toEqual({ roles: [], deciderSources: [] });
  });
});
