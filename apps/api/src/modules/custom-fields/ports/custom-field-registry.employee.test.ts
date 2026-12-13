import { describe, expect, it, vi } from 'vitest';
import type { CustomFieldBindings, CustomFieldDefinition } from '@nodus/contracts';
import { ErrorCode } from '@nodus/contracts';

import type { CustomFieldIssue } from '../values/value-validator.js';
import { CustomFieldRegistryProvider } from './custom-field-registry.provider.js';

/**
 * «Карточка сотрудника» (#814): публичный реестр без места не отдаёт
 * employee-only, но отдаёт комбинированный (карточка + тип задачи);
 * prepareUpdate/refs работают через приватный allDefinitions, target-less
 * запись employee-only получает not_in_type. Фикстуры локальные — файл
 * отдельный, чтобы основной тест провайдера держался в лимите I5.
 */

const ACTOR = { id: 'author-1', permissions: [] };

const bindings = (overrides: Partial<CustomFieldBindings> = {}): CustomFieldBindings => ({
  processTypeIds: [],
  projectTypeIds: [],
  nodeKindIds: [],
  registryIds: [],
  resourceTypeIds: [],
  employeeCard: false,
  ...overrides,
});

const definition = (
  overrides: Partial<CustomFieldDefinition> & Pick<CustomFieldDefinition, 'id' | 'type'>,
): CustomFieldDefinition =>
  ({
    number: 1,
    name: 'Поле',
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: bindings(),
    sortOrder: 0,
    createdAt: '2026-11-06T00:00:00.000Z',
    updatedAt: '2026-11-06T00:00:00.000Z',
    ...overrides,
  }) as CustomFieldDefinition;

function makeRegistry(definitions: CustomFieldDefinition[]) {
  const repository = {
    list: vi.fn(async () => []),
    syncTargets: vi.fn(async () => undefined),
  };
  const mapper = { toDtos: vi.fn(async () => definitions), toDto: vi.fn() };
  const validator = { validate: vi.fn(async (): Promise<CustomFieldIssue[]> => []) };
  const defaults = { resolve: vi.fn(async () => ({})) };
  const hydrator = {
    hydrate: vi.fn(async (): Promise<unknown[]> => []),
    hydrateMany: vi.fn(async (): Promise<unknown[]> => []),
  };
  const logger = { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const registry = new CustomFieldRegistryProvider(
    repository as never,
    mapper as never,
    validator as never,
    defaults as never,
    hydrator as never,
    logger as never,
  );
  return { registry, repository };
}

describe('CustomFieldRegistry: «Карточка сотрудника» (#814)', () => {
  const employeeOnly = definition({
    id: 'f-employee',
    type: 'text',
    bindings: bindings({ employeeCard: true }),
  });
  const combined = definition({
    id: 'f-combined',
    type: 'text',
    bindings: bindings({ employeeCard: true, processTypeIds: ['t-1'] }),
  });

  it('публичный реестр без места: employee-only скрыт, комбинированный отдан', async () => {
    const { registry } = makeRegistry([
      employeeOnly,
      combined,
      definition({ id: 'f-task', type: 'text' }),
      definition({ id: 'f-company', type: 'text', isCompany: true }),
    ]);
    const plain = await registry.definitions();
    expect(plain.map((entry) => entry.id)).not.toContain('f-employee');
    expect(plain.map((entry) => entry.id)).toEqual(['f-combined', 'f-task', 'f-company']);

    const employee = await registry.definitions({ target: { kind: 'employee' } });
    expect(employee.map((entry) => entry.id)).toEqual(['f-employee', 'f-combined']);

    const task = await registry.definitions({ target: { kind: 'process_type', id: 't-1' } });
    expect(task.map((entry) => entry.id)).toEqual(['f-combined']);
  });

  it('prepareUpdate видит employee через приватный реестр', async () => {
    const { registry } = makeRegistry([employeeOnly]);
    const { next, changes } = await registry.prepareUpdate({
      current: {},
      patch: { 'f-employee': 'Юрист' },
      actor: ACTOR,
      target: { kind: 'employee' },
    });
    expect(next).toEqual({ 'f-employee': 'Юрист' });
    expect(changes).toEqual([{ fieldId: 'f-employee', from: null, to: 'Юрист' }]);
  });

  it('syncPlaceBindings employee — программная ошибка, привязка не пишется', async () => {
    const { registry } = makeRegistry([employeeOnly]);
    await expect(registry.syncPlaceBindings({ kind: 'employee' } as never, [], [])).rejects.toThrow(
      'employee card has no place bindings',
    );
  });

  it('без места employee-only писать нельзя — not_in_type, не unknown', async () => {
    const { registry } = makeRegistry([employeeOnly]);
    await expect(
      registry.prepareUpdate({ current: {}, patch: { 'f-employee': 'Юрист' }, actor: ACTOR }),
    ).rejects.toMatchObject({
      code: ErrorCode.CUSTOM_FIELD_VALUE_INVALID,
      details: { issues: [expect.objectContaining({ reason: 'not_in_type' })] },
    });
  });

  it('комбинированный атрибут без места — обычный: значение записи принимается', async () => {
    const { registry } = makeRegistry([combined]);
    const { next } = await registry.prepareUpdate({
      current: {},
      patch: { 'f-combined': 'Юрист' },
      actor: ACTOR,
    });
    expect(next).toEqual({ 'f-combined': 'Юрист' });
  });
});
