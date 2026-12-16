import { describe, expect, it } from 'vitest';

import { checkOne, type ReferenceFacts } from './reference-check.js';

const PROJECT_WORK = '11111111-1111-4111-8111-111111111111';
const PROJECT_OVERTIME = '22222222-2222-4222-8222-222222222222';
const TYPE_CONTRACT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TYPE_OVERTIME = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

/** Базовый набор фактов портов для проверки атрибута типа `project`. */
function baseFacts(): ReferenceFacts {
  return {
    scalarIds: (v) => (Array.isArray(v) ? v : [String(v)]),
    knownUsers: new Set(),
    activeUsers: new Set(),
    departmentById: new Map(),
    itemById: new Map(),
    currencyById: new Map(),
    activeCounterparties: new Set(),
    visibleProjects: new Set([PROJECT_WORK, PROJECT_OVERTIME]),
    trustedProjects: new Set([PROJECT_WORK, PROJECT_OVERTIME]),
    projectTypeById: new Map([
      [PROJECT_WORK, TYPE_CONTRACT],
      [PROJECT_OVERTIME, TYPE_OVERTIME],
    ]),
    visibleTasks: new Set(),
    visibleLetters: new Set(),
    visibleNodes: new Set(),
  };
}

describe('checkOne: ограничение типов проектов атрибута project (#1616)', () => {
  it('пропускает проект разрешённого типа и отклоняет проект запрещённого типа', () => {
    const definition = {
      id: 'f-proj',
      type: 'project' as const,
      settings: { projectTypeIds: [TYPE_CONTRACT] },
    };
    const facts = baseFacts();

    expect(checkOne({ definition, value: PROJECT_WORK, ...facts })).toBeNull();
    expect(checkOne({ definition, value: PROJECT_OVERTIME, ...facts })).toEqual({
      reason: 'not_found',
      message: 'Project type is not allowed for this field',
    });
  });

  it('без ограничения projectTypeIds принимает проект любого видимого типа', () => {
    const definition = { id: 'f-proj', type: 'project' as const, settings: {} };
    const facts = baseFacts();

    expect(checkOne({ definition, value: PROJECT_WORK, ...facts })).toBeNull();
    expect(checkOne({ definition, value: PROJECT_OVERTIME, ...facts })).toBeNull();
  });
});
