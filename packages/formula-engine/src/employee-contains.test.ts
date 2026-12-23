import { describe, expect, it } from 'vitest';
import type { FormulaNode } from '@nodus/contracts';

import { extractDeps } from './deps.js';
import { evaluate } from './evaluate.js';
import { inferType } from './infer-type.js';
import { lit, op, record, resolver } from './test-kit.js';
import type { FormulaRegistryMeta } from './types.js';
import { validateFormula } from './validate.js';

/** Тесты сущности сотрудника (`current_user`, `record_user`, `ref_field(user)`) и функции `contains` (#1808). */

const REGISTRY: FormulaRegistryMeta = {
  byNumber: new Map([
    [1, { number: 1, type: 'user' }],
    [2, { number: 2, type: 'user', multiple: true }],
    [3, { number: 3, type: 'text', employeeCard: true, employeeOnly: true }],
    [4, { number: 4, type: 'text', employeeCard: true, employeeOnly: false }],
    [5, { number: 5, type: 'text' }],
    [6, { number: 6, type: 'project', multiple: true }],
    [7, { number: 7, type: 'project' }],
  ]),
};

const CURRENT_RATE: FormulaNode = {
  kind: 'system',
  source: { kind: 'current_user' },
  entity: 'employee',
  key: 'workRate',
};

const CREATOR_ROLES: FormulaNode = {
  kind: 'system',
  source: { kind: 'record_user', role: 'creator' },
  entity: 'employee',
  key: 'roles',
};

describe('employee sources: validateFormula, inferType, extractDeps (#1808 Р1/Р2)', () => {
  it('current_user запрещён по умолчанию и проходит при allowCurrentUser: true', () => {
    const cond = op('lt', CURRENT_RATE, lit(1));
    const blocked = validateFormula(cond, { hostKind: 'task', meta: REGISTRY });
    expect(blocked.ok).toBe(false);
    expect(blocked.issues[0]?.code).toBe('source_forbidden');

    const allowed = validateFormula(cond, {
      hostKind: 'task',
      meta: REGISTRY,
      allowCurrentUser: true,
      targetFieldType: 'bool',
    });
    expect(allowed.ok).toBe(true);
    expect(allowed.type).toBe('boolean');
  });

  it('employeeCard допустимо на источниках сотрудника, employeeOnly запрещено на self, комбинированное допустимо везде', () => {
    const empOnlyOnCurrent: FormulaNode = {
      kind: 'field',
      source: { kind: 'current_user' },
      number: 3,
    };
    expect(
      validateFormula(empOnlyOnCurrent, {
        hostKind: 'task',
        meta: REGISTRY,
        allowCurrentUser: true,
      }).ok,
    ).toBe(true);

    const empOnlyOnSelf: FormulaNode = { kind: 'field', source: { kind: 'self' }, number: 3 };
    const selfRes = validateFormula(empOnlyOnSelf, { hostKind: 'task', meta: REGISTRY });
    expect(selfRes.ok).toBe(false);
    expect(selfRes.issues[0]?.code).toBe('source_forbidden');

    const regularOnCurrent: FormulaNode = {
      kind: 'field',
      source: { kind: 'current_user' },
      number: 5,
    };
    const regRes = validateFormula(regularOnCurrent, {
      hostKind: 'task',
      meta: REGISTRY,
      allowCurrentUser: true,
    });
    expect(regRes.ok).toBe(false);
    expect(regRes.issues[0]?.code).toBe('source_forbidden');

    // Комбинированное поле (employeeCard: true, employeeOnly: false) валидно и на self, и на сотруднике.
    expect(
      validateFormula(
        { kind: 'field', source: { kind: 'self' }, number: 4 },
        { hostKind: 'task', meta: REGISTRY },
      ).ok,
    ).toBe(true);
    expect(
      validateFormula(
        { kind: 'field', source: { kind: 'record_user', role: 'creator' }, number: 4 },
        { hostKind: 'task', meta: REGISTRY },
      ).ok,
    ).toBe(true);
  });

  it('ref_field(user) разрешён только для одиночного поля user, роли record_user фильтруются по hostKind', () => {
    const singleUserRef: FormulaNode = {
      kind: 'system',
      source: { kind: 'ref_field', field: 1 },
      entity: 'employee',
      key: 'departmentName',
    };
    expect(validateFormula(singleUserRef, { hostKind: 'task', meta: REGISTRY }).ok).toBe(true);

    const multiUserRef: FormulaNode = {
      kind: 'system',
      source: { kind: 'ref_field', field: 2 },
      entity: 'employee',
      key: 'departmentName',
    };
    expect(validateFormula(multiUserRef, { hostKind: 'task', meta: REGISTRY }).ok).toBe(false);

    // У папки (node) нет ролей record_user.
    const badRole = validateFormula(CREATOR_ROLES, { hostKind: 'node', meta: REGISTRY });
    expect(badRole.ok).toBe(false);
    expect(badRole.issues[0]?.code).toBe('source_forbidden');
  });

  it('extractDeps выделяет current_user и record_user с ролью', () => {
    expect(extractDeps(CURRENT_RATE)).toEqual([{ kind: 'current_user' }]);
    expect(extractDeps(CREATOR_ROLES)).toEqual([{ kind: 'record_user', userRole: 'creator' }]);
  });
});

describe('contains («СОДЕРЖИТ»): тайпинг и вычисление (#1808 Р1)', () => {
  it('проверяет вхождение в список ролей, список ссылок (multiple ref) и подстроку (регистронезависимо)', () => {
    const hasRole: FormulaNode = {
      kind: 'call',
      fn: 'contains',
      args: [CREATOR_ROLES, lit('финансовый директор')],
    };
    expect(inferType(hasRole, REGISTRY).type).toBe('boolean');

    const res = resolver({
      recordUsers: {
        creator: record({}, { roles: ['Сотрудник', 'Финансовый директор'] }),
      },
    });
    expect(evaluate(hasRole, res)).toEqual({ value: true, error: null });

    const missingRole: FormulaNode = {
      kind: 'call',
      fn: 'contains',
      args: [CREATOR_ROLES, lit('Директор')],
    };
    expect(evaluate(missingRole, res)).toEqual({ value: false, error: null });

    // Проверка `(list, ref)` для множественного атрибута проектов.
    const hasProject: FormulaNode = {
      kind: 'call',
      fn: 'contains',
      args: [
        { kind: 'field', source: { kind: 'self' }, number: 6 },
        { kind: 'field', source: { kind: 'self' }, number: 7 },
      ],
    };
    expect(inferType(hasProject, REGISTRY)).toEqual({ type: 'boolean', issues: [] });
    expect(evaluate(hasProject, resolver({ self: { 6: ['p-1', 'p-2'], 7: 'p-2' } }))).toEqual({
      value: true,
      error: null,
    });

    // Проверка подстроки в строке.
    const substr: FormulaNode = {
      kind: 'call',
      fn: 'contains',
      args: [lit('Отдел КЖ-1'), lit('кж')],
    };
    expect(evaluate(substr, resolver({}))).toEqual({ value: true, error: null });
    expect(
      evaluate({ kind: 'call', fn: 'contains', args: [lit('Отдел КЖ-1'), lit('')] }, resolver({})),
    ).toEqual({ value: false, error: null });
  });

  it('отклоняет несовместимые типы аргументов в inferType', () => {
    const bad = inferType({ kind: 'call', fn: 'contains', args: [lit(42), lit('4')] }, REGISTRY);
    expect(bad.issues[0]?.code).toBe('type_mismatch');
  });
});
