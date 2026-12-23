import { vi } from 'vitest';
import type { Mock } from 'vitest';
import type { CustomFieldDefinition } from '@nodus/contracts';

import type { CustomFieldIssue } from '../values/value-validator.js';
import { CustomFieldRegistryProvider } from './custom-field-registry.provider.js';

/** Фикстуры порта реестра (I5): определение, актёр и провайдер на моках. */

/** Явный тип: иначе tsc тянет непортируемый тип vitest-спая в декларации. */
export interface RegistryKit {
  registry: CustomFieldRegistryProvider;
  repository: { list: Mock; syncTargets: Mock };
  mapper: { toDtos: Mock; toDto: Mock; toCoreDefinitions: Mock };
  validator: { validate: Mock };
  defaults: { resolve: Mock };
  hydrator: { hydrate: Mock; hydrateMany: Mock };
}

export const definition = (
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
    bindings: { processTypeIds: [], projectTypeIds: [], nodeKindIds: [], employeeCard: false },
    sortOrder: 0,
    createdAt: '2026-11-06T00:00:00.000Z',
    updatedAt: '2026-11-06T00:00:00.000Z',
    ...overrides,
  }) as CustomFieldDefinition;

export const ACTOR = { id: 'author-1', permissions: [] };
export const BYN = '99999999-9999-4999-8999-999999999999';

export function makeRegistry(definitions: CustomFieldDefinition[]): RegistryKit {
  const repository = {
    list: vi.fn(async () => []),
    syncTargets: vi.fn(async () => undefined),
  };
  const mapper = {
    toDtos: vi.fn(async () => definitions),
    toDto: vi.fn(),
    toCoreDefinitions: vi.fn(() => definitions),
  };
  const validator = { validate: vi.fn(async (): Promise<CustomFieldIssue[]> => []) };
  const defaults = {
    resolve: vi.fn<(defs: readonly CustomFieldDefinition[]) => Promise<Record<string, unknown>>>(
      async () => ({}),
    ),
  };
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
  return { registry, repository, validator, defaults, mapper, hydrator };
}
