import { describe, expect, it } from 'vitest';

import { awaitingRoles } from './awaiting-roles.js';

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
});
