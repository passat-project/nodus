import { describe, expect, it } from 'vitest';

import type { ActionDef, StageRow } from '../workflow.repository.js';
import { gateFacts } from '../gate-facts.test-helper.js';
import { actionOptions } from './transition-availability.js';

/** Минимум субъекта: роль исполнителя, без обхода. */
const subject = {
  roles: new Set(['assignee']),
  permissions: [] as string[],
  bypassConditions: false,
  actsWithoutConditions: false,
  canOverrideGates: false,
  stageId: 's1',
  facts: gateFacts(),
};

/** Стадии документа: s1 — рабочая, s9 — завершённая (финальный статус). */
const stages = [
  { id: 's1', systemState: 'active' },
  { id: 's9', systemState: 'closed' },
] as unknown as StageRow[];

function action(overrides: Partial<ActionDef>): ActionDef {
  return {
    id: 'a1',
    name: 'Замечание',
    stageId: 's1',
    display: 'button',
    sortOrder: 0,
    rules: {
      conditions: [{ kind: 'role_in', roles: ['assignee'] }],
      validators: [],
      steps: [],
    },
    form: { enabled: true, sections: [] },
    ...overrides,
  } as unknown as ActionDef;
}

describe('actionOptions — действия в панели карточки (#633)', () => {
  it('свои действия статуса раньше «из любого», порядок — sortOrder', () => {
    const result = actionOptions(
      {
        stages,
        actions: [
          action({ id: 'any', stageId: null, sortOrder: 0 }),
          action({ id: 'b', stageId: 's1', sortOrder: 1 }),
          action({ id: 'a', stageId: 's1', sortOrder: 0 }),
        ],
      },
      subject,
    );
    expect(result.map((entry) => entry.id)).toEqual(['a', 'b', 'any']);
  });

  it('чужой статус и недоступная роль в карточку не попадают', () => {
    const result = actionOptions(
      {
        stages,
        actions: [
          action({ id: 'other', stageId: 's2' }),
          action({
            id: 'role',
            rules: {
              conditions: [{ kind: 'role_in', roles: ['creator'] }],
              validators: [],
              steps: [],
            },
          }),
        ],
      },
      subject,
    );
    expect(result).toEqual([]);
  });

  it('действие с шагами видно и нажимается (#634)', () => {
    const result = actionOptions(
      {
        stages,
        actions: [
          action({
            id: 'steps',
            rules: {
              conditions: [{ kind: 'role_in', roles: ['assignee'] }],
              validators: [],
              steps: [{ kind: 'assign_number' }],
            },
          }),
        ],
      },
      subject,
    );
    expect(result.map((entry) => entry.id)).toEqual(['steps']);
  });

  it('окно уходит только если включено', () => {
    const off = action({ id: 'off', form: { enabled: false, sections: [] } });
    const on = action({ id: 'on' });
    const result = actionOptions({ stages, actions: [off, on] }, subject);
    expect(result.find((entry) => entry.id === 'off')?.form).toBeNull();
    expect(result.find((entry) => entry.id === 'on')?.form).toMatchObject({ enabled: true });
    // Гейтов нет — кнопка доступна.
    expect(result.every((entry) => entry.blockedBy.length === 0)).toBe(true);
  });

  it('непройденный гейт отдаётся в blockedBy — кнопка видна с причиной (#740)', () => {
    const gated = action({
      id: 'gated',
      rules: {
        conditions: [{ kind: 'role_in', roles: ['assignee'] }],
        validators: [{ kind: 'time_logged' }],
        steps: [],
      },
    });
    const [only] = actionOptions({ stages, actions: [gated] }, subject);
    expect(only?.blockedBy).toEqual([{ kind: 'time_logged' }]);
  });

  it('«в любом статусе» не показывается в завершённой записи (решение 16.11)', () => {
    const result = actionOptions(
      {
        stages,
        actions: [action({ id: 'any', stageId: null }), action({ id: 'explicit', stageId: 's9' })],
      },
      { ...subject, stageId: 's9' },
    );
    // Явно поставленное на закрытый статус — работает, «любое» — нет.
    expect(result.map((entry) => entry.id)).toEqual(['explicit']);
  });

  it('вакансия решающих: условие данных не снимает вакансию, снимает только условие актора', () => {
    const vacant = action({
      id: 'vacant',
      rules: {
        conditions: [
          {
            kind: 'records',
            query: { subject: { kind: 'self' }, where: [], quantifier: 'all' },
          },
        ],
        validators: [],
        steps: [],
      },
    });
    const withVacancy = {
      ...subject,
      actsWithoutConditions: false,
      canOverrideGates: true,
      vacantDeciderTransitionIds: new Set(['vacant']),
    };

    // Когда условие данных не выполнено — кнопка вообще скрыта.
    expect(actionOptions({ stages, actions: [vacant] }, withVacancy)).toEqual([]);

    // Условие данных выполнено, но актор не проходит условия «кто видит» —
    // кнопка видна с блокировкой `decider_vacant` (условие данных вакансию не снимает).
    const [only] = actionOptions({ stages, actions: [vacant] }, withVacancy, {
      conditionsPass: () => true,
    });
    expect(only?.blockedBy).toEqual([{ kind: 'decider_vacant' }]);
  });
});
