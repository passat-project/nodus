import { describe, expect, it } from 'vitest';
import type { NodeKind } from '@nodus/contracts';

import { cloneNodeKindConfigWithFreshIds } from './node-kind-copy.helper.js';

const KIND_ID = '00000000-0000-4000-8000-000000000001';
const IND_A = '11111111-1111-4111-8111-111111111111';
const IND_B = '22222222-2222-4222-8222-222222222222';
const ACT_1 = '33333333-3333-4333-8333-333333333333';
const ACT_2 = '44444444-4444-4444-8444-444444444444';

/** Создаёт минимальную конфигурацию вида папки для проверки клонирования. */
function makeKind(overrides: Partial<NodeKind> = {}): NodeKind {
  return {
    id: KIND_ID,
    name: 'Раздел',
    icon: 'folder',
    color: 'blue',
    archivedAt: null,
    form: { fields: [] },
    indicators: [],
    actions: [],
    titleFormula: null,
    ...overrides,
  };
}

describe('cloneNodeKindConfigWithFreshIds (#857)', () => {
  it('перегенерирует UUID показателей и действий и обновляет ссылки в формуле и действиях', () => {
    const source = makeKind({
      form: { fields: [{ fieldId: 'cf-1', state: 'optional' }] } as never,
      indicators: [
        { id: IND_A, kind: 'summary', name: 'Всего' },
        { id: IND_B, kind: 'pointer', name: 'Текущая' },
      ] as never,
      actions: [
        {
          id: ACT_1,
          name: 'Запуск',
          conditions: [{ kind: 'formula', formula: { ref: `ind.${IND_A}` } }],
          validators: [{ kind: 'formula', title: 'Проверка', formula: `{ind.${IND_B}} > 0` }],
          nested: [`ind.${IND_A}`, `ind.${IND_B}`],
        },
        {
          id: ACT_2,
          name: 'Второе',
          conditions: [],
        },
      ] as never,
      titleFormula: `{name} [Всего: {ind.${IND_A}}, тек: ind.${IND_B}]`,
    });

    const cloned = cloneNodeKindConfigWithFreshIds(source);

    expect(cloned.indicators).toHaveLength(2);
    const newIndA = cloned.indicators[0]!.id;
    const newIndB = cloned.indicators[1]!.id;
    expect(newIndA).not.toBe(IND_A);
    expect(newIndB).not.toBe(IND_B);
    expect(newIndA).not.toBe(newIndB);

    expect(cloned.actions).toHaveLength(2);
    expect(cloned.actions[0]!.id).not.toBe(ACT_1);
    expect(cloned.actions[1]!.id).not.toBe(ACT_2);

    // Проверяем обновление ссылок на показатели внутри вложенных объектов, массивов и titleFormula.
    const serializedAction = JSON.stringify(cloned.actions[0]);
    expect(serializedAction).not.toContain(IND_A);
    expect(serializedAction).not.toContain(IND_B);
    expect(serializedAction).toContain(`ind.${newIndA}`);
    expect(serializedAction).toContain(`{ind.${newIndB}}`);

    expect(cloned.titleFormula).toBe(`{name} [Всего: {ind.${newIndA}}, тек: ind.${newIndB}]`);
    expect(cloned.form).toEqual(source.form);
    // Исходный объект остаётся неизменным.
    expect((source.indicators![0] as { id: string }).id).toBe(IND_A);
    expect(source.titleFormula).toContain(IND_A);
  });

  it('корректно обрабатывает пустые или отсутствующие indicators/actions и null titleFormula', () => {
    const empty = makeKind({
      indicators: undefined,
      actions: undefined,
      titleFormula: null,
    });
    const clonedEmpty = cloneNodeKindConfigWithFreshIds(empty);
    expect(clonedEmpty).toEqual({
      form: { fields: [] },
      indicators: [],
      actions: [],
      titleFormula: null,
    });

    // Без показателей ссылки внутри действий и titleFormula остаются нетронутыми.
    const actionsOnly = makeKind({
      indicators: [],
      actions: [{ id: ACT_1, name: 'Без показателей', expr: `ind.${IND_A}` }] as never,
      titleFormula: `{name} {ind.${IND_A}}`,
    });
    const clonedActionsOnly = cloneNodeKindConfigWithFreshIds(actionsOnly);
    expect(clonedActionsOnly.actions[0]!.id).not.toBe(ACT_1);
    expect((clonedActionsOnly.actions[0] as unknown as { expr: string }).expr).toBe(`ind.${IND_A}`);
    expect(clonedActionsOnly.titleFormula).toBe(`{name} {ind.${IND_A}}`);
  });
});
