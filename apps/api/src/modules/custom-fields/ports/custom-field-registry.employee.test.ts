import { describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition } from '@nodus/contracts';
import { ErrorCode } from '@nodus/contracts';

import type { CustomFieldIssue } from '../values/value-validator.js';
import { CustomFieldRegistryProvider } from './custom-field-registry.provider.js';

/**
 * Атрибуты сотрудников (#814): публичный реестр без места employee не отдаёт,
 * prepareUpdate/refs работают через приватный allDefinitions, target-less
 * запись employee получает not_in_type. Фикстуры локальные — файл отдельный,
 * чтобы основной тест провайдера держался в лимите I5.
 */

const ACTOR = { id: 'author-1', permissions: [] };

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
    isEmployee: false,
    companyValue: null,
    bindings: { processTypeIds: [], projectTypeIds: [], nodeKindIds: [] },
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

describe('CustomFieldRegistry: атрибуты сотрудников (#814)', () => {
  const employee = definition({ id: 'f-employee', type: 'text', isEmployee: true });

  it('публичный definitions без места employee не отдаёт; с местом employee — только его', async () => {
    const { registry } = makeRegistry([
      employee,
      definition({ id: 'f-task', type: 'text' }),
      definition({ id: 'f-company', type: 'text', isCompany: true }),
    ]);
    const plain = await registry.definitions();
    expect(plain.map((entry) => entry.id)).not.toContain('f-employee');
    expect(plain.map((entry) => entry.id)).toEqual(['f-task', 'f-company']);

    const employeeOnly = await registry.definitions({ target: { kind: 'employee' } });
    expect(employeeOnly.map((entry) => entry.id)).toEqual(['f-employee']);
  });

  it('prepareUpdate видит employee через приватный реестр', async () => {
    const { registry } = makeRegistry([employee]);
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
    const { registry } = makeRegistry([employee]);
    await expect(registry.syncPlaceBindings({ kind: 'employee' } as never, [], [])).rejects.toThrow(
      'employee has no place bindings',
    );
  });

  it('без места employee-атрибут писать нельзя — not_in_type, не unknown', async () => {
    const { registry } = makeRegistry([employee]);
    await expect(
      registry.prepareUpdate({ current: {}, patch: { 'f-employee': 'Юрист' }, actor: ACTOR }),
    ).rejects.toMatchObject({
      code: ErrorCode.CUSTOM_FIELD_VALUE_INVALID,
      details: { issues: [expect.objectContaining({ reason: 'not_in_type' })] },
    });
  });
});
