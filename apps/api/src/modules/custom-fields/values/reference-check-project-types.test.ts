import { describe, expect, it } from 'vitest';

import { checkOne, type ReferenceFacts } from './reference-check.js';

const PROJECT_WORK = '11111111-1111-4111-8111-111111111111';
const PROJECT_OVERTIME = '22222222-2222-4222-8222-222222222222';
const PROJECT_ARCHIVED = '33333333-3333-4333-8333-333333333333';
const PROJECT_SECRET = '44444444-4444-4444-8444-444444444444';

/** Базовый набор фактов портов для проверки атрибута типа `project` (#1748/#1749). */
function baseFacts(overrides: Partial<ReferenceFacts> = {}): ReferenceFacts {
  return {
    scalarIds: (v) => (Array.isArray(v) ? v : [String(v)]),
    knownUsers: new Set(),
    activeUsers: new Set(),
    departmentById: new Map(),
    itemById: new Map(),
    currencyById: new Map(),
    activeCounterparties: new Set(),
    visibleProjects: new Set([PROJECT_WORK, PROJECT_OVERTIME, PROJECT_ARCHIVED]),
    trustedProjects: new Set([PROJECT_WORK, PROJECT_OVERTIME, PROJECT_ARCHIVED]),
    visibleTasks: new Set(),
    visibleLetters: new Set(),
    visibleNodes: new Set(),
    ...overrides,
  };
}

describe('checkOne: filterTree, множественность и сохранение архивных значений (#1748, #1749)', () => {
  it('пропускает проект, прошедший filterTree, и отклоняет не прошедший как filter_mismatch', () => {
    const definition = {
      id: 'f-proj',
      type: 'project' as const,
      settings: { multiple: true },
    };
    const facts = baseFacts({
      filterMatchedByField: new Map([['f-proj', new Set([PROJECT_WORK])]]),
    });

    expect(checkOne({ definition, value: [PROJECT_WORK], ...facts })).toBeNull();
    expect(checkOne({ definition, value: [PROJECT_WORK, PROJECT_OVERTIME], ...facts })).toEqual({
      reason: 'filter_mismatch',
      message: 'Value does not match field filter',
    });
  });

  it('права доступа проверяются ДО filterTree (без оракула секретных проектов, I8)', () => {
    const definition = {
      id: 'f-proj',
      type: 'project' as const,
      settings: { multiple: true },
    };
    const facts = baseFacts({
      filterMatchedByField: new Map([['f-proj', new Set([PROJECT_WORK])]]),
    });

    expect(checkOne({ definition, value: [PROJECT_SECRET], ...facts })).toEqual({
      reason: 'not_found',
      message: 'Project not found or not visible',
    });
  });

  it('сохраняет уже записанный архивный проект из preservedIds при добавлении нового активного', () => {
    const definition = {
      id: 'f-proj',
      type: 'project' as const,
      settings: { multiple: true },
    };
    const facts = baseFacts({
      preservedIdsByField: new Map([['f-proj', new Set([PROJECT_ARCHIVED])]]),
      filterMatchedByField: new Map([['f-proj', new Set([PROJECT_WORK])]]),
    });

    // PROJECT_ARCHIVED не входит в filterMatched, но он уже был в записи — добавление PROJECT_WORK разрешено.
    expect(checkOne({ definition, value: [PROJECT_ARCHIVED, PROJECT_WORK], ...facts })).toBeNull();
    // Попытка заново добавить PROJECT_OVERTIME, не прошедший фильтр — отклонена.
    expect(checkOne({ definition, value: [PROJECT_ARCHIVED, PROJECT_OVERTIME], ...facts })).toEqual(
      {
        reason: 'filter_mismatch',
        message: 'Value does not match field filter',
      },
    );
  });
});
