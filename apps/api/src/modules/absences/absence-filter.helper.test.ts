import { describe, expect, it } from 'vitest';

import { extractExplicitPositiveUserIds } from './absence-filter.helper.js';

const FORMER_UUID = '00000000-0000-4000-8000-000000000999';
const SECOND_UUID = '00000000-0000-4000-8000-000000000888';

describe('extractExplicitPositiveUserIds (#1873)', () => {
  it('извлекает валидные UUID из eq/in (строка и actor-токен) и отсекает не-UUID до БД', () => {
    const ids = extractExplicitPositiveUserIds([
      {
        kind: 'group',
        logic: 'and',
        items: [
          {
            kind: 'rule',
            field: 'user',
            op: 'in',
            value: [
              { kind: 'user', id: FORMER_UUID },
              { kind: 'user', id: 'bad-id' },
              SECOND_UUID,
              'not-a-uuid',
            ],
          },
          { kind: 'rule', field: 'user', op: 'ne', value: '00000000-0000-4000-8000-000000000777' },
        ],
      },
    ]);
    expect(ids).toEqual([FORMER_UUID, SECOND_UUID]);

    expect(
      extractExplicitPositiveUserIds([
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'user', op: 'eq', value: 'not-a-uuid' }],
        },
      ]),
    ).toEqual([]);
  });
});
