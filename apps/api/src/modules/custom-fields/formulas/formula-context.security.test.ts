import { describe, expect, it, vi } from 'vitest';
import type { FormulaNode } from '@nodus/contracts';

import type { RecordValuesReader } from '../ports/record-values.port.js';
import {
  buildFieldDefinition,
  buildFormulaRecord,
  createFormulaContextService,
  createFormulaSnapshot,
  DEFAULT_REF_FIELD,
} from './formula-context.test-helper.js';

/** Матрица безопасности Р7 (#632): источники формулы не выходят за своё
 *  дерево; конфиденциальные записи исключены ДЛЯ ВСЕХ (вердикт В1). */

const source: FormulaNode = {
  kind: 'field',
  source: { kind: 'parent_task' },
  number: 3,
};

describe('FormulaContextService: видимость источников (Р7)', () => {
  it('конфиденциальный родитель — источник недоступен (null, не ошибка чтения)', async () => {
    const reader = {
      record: vi.fn(async (kind: string, id: string) => {
        if (id === 'task1') return buildFormulaRecord({ id: 'task1', parentId: 'parent1' });
        if (id === 'parent1') return buildFormulaRecord({ id: 'parent1', confidential: true });
        return null;
      }),
      subtasks: vi.fn(async () => []),
      relatedTasks: vi.fn(async () => []),
      nodeTasks: vi.fn(async () => []),
      projectNodes: vi.fn(async () => []),
    } as unknown as RecordValuesReader;
    const context = await createFormulaContextService(reader).build({
      hostKind: 'task',
      hostId: 'task1',
      asts: [source],
      snapshot: createFormulaSnapshot(),
    });
    expect(context).not.toBeNull();
    expect(context!.resolver.single({ kind: 'parent_task' })).toBeNull();
  });

  it('родитель из другого проекта — источник недоступен', async () => {
    const reader = {
      record: vi.fn(async (kind: string, id: string) => {
        if (id === 'task1') return buildFormulaRecord({ id: 'task1', parentId: 'parent1' });
        if (id === 'parent1') return buildFormulaRecord({ id: 'parent1', projectId: 'p2' });
        return null;
      }),
      subtasks: vi.fn(async () => []),
      relatedTasks: vi.fn(async () => []),
      nodeTasks: vi.fn(async () => []),
      projectNodes: vi.fn(async () => []),
    } as unknown as RecordValuesReader;
    const context = await createFormulaContextService(reader).build({
      hostKind: 'task',
      hostId: 'task1',
      asts: [source],
      snapshot: createFormulaSnapshot(),
    });
    expect(context!.resolver.single({ kind: 'parent_task' })).toBeNull();
  });

  it('ссылка на задачу чужого проекта — null; конфиденциальная цель — null', async () => {
    const ast: FormulaNode = {
      kind: 'field',
      source: { kind: 'ref_field', field: 7 },
      number: 2,
    };
    const reader = {
      record: vi.fn(async (kind: string, id: string) => {
        if (id === 'task1')
          return buildFormulaRecord({ id: 'task1', values: { 'f-ref': 'target1' } });
        if (id === 'target1') return buildFormulaRecord({ id: 'target1', projectId: 'p2' });
        return null;
      }),
      subtasks: vi.fn(async () => []),
      relatedTasks: vi.fn(async () => []),
      nodeTasks: vi.fn(async () => []),
      projectNodes: vi.fn(async () => []),
    } as unknown as RecordValuesReader;
    const context = await createFormulaContextService(reader).build({
      hostKind: 'task',
      hostId: 'task1',
      asts: [ast],
      snapshot: createFormulaSnapshot(),
    });
    expect(context!.resolver.single({ kind: 'ref_field', field: 7 })).toBeNull();
  });

  const TARGET = '11111111-1111-4111-8111-111111111111';

  it('ссылка на задачу своего проекта видна', async () => {
    const ast: FormulaNode = {
      kind: 'field',
      source: { kind: 'ref_field', field: 7 },
      number: 2,
    };
    const reader = {
      record: vi.fn(async (kind: string, id: string) => {
        if (id === 'task1') return buildFormulaRecord({ id: 'task1', values: { 'f-ref': TARGET } });
        if (id === TARGET) return buildFormulaRecord({ id: TARGET });
        if (id === 'p1') return buildFormulaRecord({ kind: 'project', id: 'p1', projectId: 'p1' });
        return null;
      }),
      subtasks: vi.fn(async () => []),
      relatedTasks: vi.fn(async () => []),
      nodeTasks: vi.fn(async () => []),
      projectNodes: vi.fn(async () => []),
    } as unknown as RecordValuesReader;
    const context = await createFormulaContextService(reader).build({
      hostKind: 'task',
      hostId: 'task1',
      asts: [ast],
      snapshot: createFormulaSnapshot(),
    });
    expect(context!.resolver.single({ kind: 'ref_field', field: 7 })).not.toBeNull();
  });

  it('письмо как цель ссылки не поддерживается V1 (O5)', async () => {
    const letterField = buildFieldDefinition({ id: 'f-letter', number: 8, type: 'letter' });
    const ast: FormulaNode = {
      kind: 'field',
      source: { kind: 'ref_field', field: 8 },
      number: 2,
    };
    const reader = {
      record: vi.fn(async (kind: string, id: string) => {
        if (id === 'task1')
          return buildFormulaRecord({ id: 'task1', values: { 'f-letter': 'letter1' } });
        return buildFormulaRecord({ id: 'letter1' });
      }),
      subtasks: vi.fn(async () => []),
      relatedTasks: vi.fn(async () => []),
      nodeTasks: vi.fn(async () => []),
      projectNodes: vi.fn(async () => []),
    } as unknown as RecordValuesReader;
    const context = await createFormulaContextService(reader).build({
      hostKind: 'task',
      hostId: 'task1',
      asts: [ast],
      snapshot: createFormulaSnapshot([DEFAULT_REF_FIELD, letterField]),
    });
    expect(context!.resolver.single({ kind: 'ref_field', field: 8 })).toBeNull();
  });

  it('компания — значения isCompany-атрибутов из реестра', async () => {
    const company = buildFieldDefinition({
      id: 'f-company',
      number: 10,
      type: 'text',
      isCompany: true,
      companyValue: { value: 'ООО Нодус' },
    });
    const reader = {
      record: vi.fn(async () => buildFormulaRecord({ id: 'task1' })),
      subtasks: vi.fn(async () => []),
      relatedTasks: vi.fn(async () => []),
      nodeTasks: vi.fn(async () => []),
      projectNodes: vi.fn(async () => []),
    } as unknown as RecordValuesReader;
    const context = await createFormulaContextService(reader).build({
      hostKind: 'task',
      hostId: 'task1',
      asts: [{ kind: 'field', source: { kind: 'company' }, number: 10 }],
      snapshot: createFormulaSnapshot([company]),
    });
    const companyRecord = context!.resolver.single({ kind: 'company' });
    expect(companyRecord?.value(10)).toBe('ООО Нодус');
  });
});
