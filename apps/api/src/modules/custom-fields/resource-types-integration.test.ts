import { describe, expect, it, vi } from 'vitest';
import type { CreateCustomFieldBody, CustomFieldDefinition } from '@nodus/contracts';
import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { assertTargetsBindable, bindingRowKind } from './definitions/binding-targets.js';
import { CounterRuleService } from './definitions/counter-rule.service.js';
import { cleanRemovedFormSlots } from './definitions/definition-form-cleanup.js';
import {
  assertBindingsUsable,
  assertNoCounterResourceBindings,
  createBindings,
  replaceBindings,
} from './definitions/definition-guards.js';
import { bindingsOf } from './definitions/definition.mapper.js';
import { DefinitionsBindingService } from './definitions/definitions-binding.service.js';
import { DefinitionsQueryService } from './definitions/definitions-query.service.js';
import { DefinitionsService } from './definitions/definitions.service.js';
import { CustomFieldRegistryProvider } from './ports/custom-field-registry.provider.js';

const RT_1 = '00000000-0000-4000-8000-000000000701';
const RT_2 = '00000000-0000-4000-8000-000000000702';
const FIELD_ID = '11111111-1111-4111-8111-111111111777';
const ACTOR_ID = '00000000-0000-4000-8000-000000000709';
const TX = {} as TransactionClient;
const NOW = new Date('2026-12-13T10:00:00.000Z');
const noop = async () => undefined;
const RT_REFS = [
  { id: RT_1, name: 'Авто', icon: 'Car', color: 'blue', archivedAt: null },
  { id: RT_2, name: 'Архив', icon: 'Box', color: 'slate', archivedAt: '2026-01-01T00:00:00Z' },
];
const makeRtPort = () => ({
  listRefs: vi.fn(async (ids?: readonly string[]) =>
    RT_REFS.filter((r) => !ids || ids.includes(r.id)),
  ),
  removeFieldFromForms: vi.fn(noop),
});

/** Создаёт базовую строку определения для моков. */
const makeRow = (over: Record<string, unknown> = {}) => ({
  id: FIELD_ID,
  number: 11,
  type: 'text',
  name: 'Госномер',
  hint: null,
  settings: {},
  defaultValue: null,
  reportIndexed: false,
  isCompany: false,
  employeeCard: false,
  requiredOnInvite: false,
  sortOrder: 0,
  createdAt: NOW,
  updatedAt: NOW,
  bindings: [] as { targetKind: string; targetId: string }[],
  companyValue: null,
  ...over,
});

/** Создаёт тестовый экземпляр DefinitionsService и сопутствующие моки. */
function makeService(resourceTypes?: unknown) {
  const baseRow = makeRow();
  const definitions = {
    list: vi.fn(async () => [baseRow]),
    findById: vi.fn(async () => baseRow),
    countAll: vi.fn(async () => 0),
    findByName: vi.fn(async () => null),
    maxSortOrder: vi.fn(async () => 0),
    nextNumber: vi.fn(async () => 11),
    create: vi.fn(async (data: object) => ({ ...baseRow, ...data })),
    update: vi.fn(async (_id: string, data: object) => ({ ...baseRow, ...data })),
    remove: vi.fn(noop),
    bindTarget: vi.fn(noop),
    unbindTarget: vi.fn(async () => true),
    replaceTargets: vi.fn(noop),
    lockRegistry: vi.fn(noop),
  };
  const mapper = {
    toDtos: vi.fn(async (rows: unknown[]) => rows),
    toDto: vi.fn(async (r: unknown) => r),
  };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn(TX)) };
  const eventBus = { emit: vi.fn(noop) };
  const catalog = { typeRefs: vi.fn(async () => []) };
  const targets = { projectTypes: vi.fn(async () => []), nodeKinds: vi.fn(async () => []) };
  const cleaner = { removeFieldFromForm: vi.fn(noop) };
  const procCleaner = { removeFieldFromCreationForms: vi.fn(async () => []) };
  const counterRules = {
    assertShape: vi.fn(),
    assertReachable: vi.fn(noop),
    assertTriggers: vi.fn(noop),
    assertInsertions: vi.fn(noop),
    assertNotLocked: vi.fn(noop),
    applyRule: vi.fn(async () => ''),
    applyOnCreate: vi.fn(noop),
    applyNext: vi.fn(noop),
    ruleOf: vi.fn(async () => null),
  };
  const query = new DefinitionsQueryService(
    definitions as never,
    mapper as never,
    { usage: vi.fn(async () => ({})) } as never,
    catalog as never,
    { countValues: vi.fn(async () => 0) } as never,
  );
  const logger = { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const service = new DefinitionsService(
    definitions as never,
    mapper as never,
    { validate: vi.fn(async () => []) } as never,
    txRunner as never,
    eventBus as never,
    { dictionaryRefs: vi.fn(async () => []), itemRefs: vi.fn(async () => []) } as never,
    catalog as never,
    targets as never,
    cleaner as never,
    { applyWithinTx: vi.fn(noop) } as never,
    counterRules as never,
    procCleaner as never,
    query,
    logger as never,
    undefined,
    resourceTypes as never,
  );
  const bindingService = new DefinitionsBindingService(
    definitions as never,
    mapper as never,
    txRunner as never,
    eventBus as never,
    catalog as never,
    targets as never,
    cleaner as never,
    procCleaner as never,
    logger as never,
    counterRules as never,
    undefined,
    resourceTypes as never,
  );
  return { service, bindingService, definitions, mapper, query, catalog, targets };
}

describe('интеграция типов ресурсов в custom-fields (#470)', () => {
  it('binding-targets, definition-guards, mapper и cleanRemovedFormSlots работают с resource_type', async () => {
    expect(bindingRowKind('resource-type')).toBe('resource_type');

    const resourceTypes = makeRtPort();
    const { catalog, targets, definitions } = makeService(resourceTypes);

    await expect(
      assertTargetsBindable(catalog as never, targets as never, 'resource-type', [RT_1], {
        resourceTypes: resourceTypes as never,
      }),
    ).resolves.toBeUndefined();
    await expect(
      assertTargetsBindable(catalog as never, targets as never, 'resource-type', [RT_2], {
        resourceTypes: resourceTypes as never,
        allowArchived: new Set([RT_2]),
      }),
    ).resolves.toBeUndefined();
    await expect(
      assertTargetsBindable(catalog as never, targets as never, 'resource-type', [RT_2], {
        resourceTypes: resourceTypes as never,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.CUSTOM_FIELD_BINDING_INVALID });
    await expect(
      assertTargetsBindable(catalog as never, targets as never, 'resource-type', [RT_1]),
    ).rejects.toMatchObject({ code: ErrorCode.CUSTOM_FIELD_BINDING_INVALID });

    expect(() =>
      createBindings({
        isCompany: true,
        bindings: {
          processTypeIds: [],
          projectTypeIds: [],
          nodeKindIds: [],
          registryIds: [],
          resourceTypeIds: [RT_1],
          employeeCard: false,
        },
      } as unknown as CreateCustomFieldBody),
    ).toThrow('Company variable cannot have bindings');

    await assertBindingsUsable(
      catalog as never,
      targets as never,
      { processTypeIds: [], projectTypeIds: [], nodeKindIds: [], resourceTypeIds: [RT_1] },
      { resourceTypes: resourceTypes as never },
    );
    await replaceBindings(
      definitions as never,
      FIELD_ID,
      { processTypeIds: [], projectTypeIds: [], nodeKindIds: [], resourceTypeIds: [RT_1] },
      TX,
    );
    expect(definitions.replaceTargets).toHaveBeenCalledWith(FIELD_ID, 'resource_type', [RT_1], TX);

    expect(
      bindingsOf({
        employeeCard: false,
        bindings: [
          { targetKind: 'resource_type', targetId: RT_2 },
          { targetKind: 'resource_type', targetId: RT_1 },
        ],
      }),
    ).toMatchObject({ resourceTypeIds: [RT_1, RT_2] });

    await cleanRemovedFormSlots(
      { removeFieldFromForm: vi.fn(noop) } as never,
      makeRow({ bindings: [{ targetKind: 'resource_type', targetId: RT_1 }] }) as never,
      {
        processTypeIds: [],
        projectTypeIds: [],
        nodeKindIds: [],
        registryIds: [],
        resourceTypeIds: [],
        employeeCard: false,
      },
      ACTOR_ID,
      TX,
      undefined,
      undefined,
      resourceTypes as never,
    );
    expect(resourceTypes.removeFieldFromForms).toHaveBeenCalledWith(FIELD_ID, [RT_1], TX);
  });

  it('счётчик (counter) запрещён для resource_type в POST, PATCH, bind и CounterRuleService', async () => {
    expect(() => assertNoCounterResourceBindings('counter', [RT_1])).toThrowError(
      expect.objectContaining({ code: ErrorCode.CUSTOM_FIELD_BINDING_INVALID }),
    );
    expect(() => assertNoCounterResourceBindings('text', [RT_1])).not.toThrow();

    const resourceTypes = makeRtPort();
    const { service, bindingService, definitions } = makeService(resourceTypes);
    const bindings = {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [],
      resourceTypeIds: [RT_1],
      employeeCard: false,
    };

    await expect(
      service.create({ type: 'counter', name: 'Счётчик', bindings } as never, ACTOR_ID),
    ).rejects.toMatchObject({ code: ErrorCode.CUSTOM_FIELD_BINDING_INVALID });

    definitions.findById.mockResolvedValue(makeRow({ type: 'counter' }));
    await expect(service.update(FIELD_ID, { bindings } as never, ACTOR_ID)).rejects.toMatchObject({
      code: ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
    });
    await expect(
      bindingService.bind(FIELD_ID, 'resource-type', RT_1, ACTOR_ID),
    ).rejects.toMatchObject({ code: ErrorCode.CUSTOM_FIELD_BINDING_INVALID });

    const counterRules = new CounterRuleService(
      { list: vi.fn(async () => []) } as never,
      {} as never,
      { typeRefs: vi.fn(async () => []) } as never,
    );
    await expect(
      counterRules.assertReachable(
        { containers: [], period: 'none', template: [{ kind: 'counter' }], startValue: 1, step: 1 },
        bindings,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.CUSTOM_FIELD_BINDING_INVALID });
  });

  it('DefinitionsBindingService.unbind и DefinitionsService.remove очищают формы типов ресурсов', async () => {
    const resourceTypes = makeRtPort();
    const { service, bindingService, definitions } = makeService(resourceTypes);

    await bindingService.bind(FIELD_ID, 'resource-type', RT_1, ACTOR_ID);
    expect(definitions.bindTarget).toHaveBeenCalledWith(FIELD_ID, 'resource_type', RT_1, TX);

    await bindingService.unbind(FIELD_ID, 'resource-type', RT_1, ACTOR_ID);
    expect(resourceTypes.removeFieldFromForms).toHaveBeenCalledWith(FIELD_ID, [RT_1], TX);

    definitions.findById.mockResolvedValue(
      makeRow({ bindings: [{ targetKind: 'resource_type', targetId: RT_1 }] }),
    );
    await service.remove(FIELD_ID, ACTOR_ID);
    expect(resourceTypes.removeFieldFromForms).toHaveBeenCalledWith(FIELD_ID, null, TX);
  });

  it('DefinitionsQueryService.list(resource) и CustomFieldRegistryProvider фильтруют по resource_type', async () => {
    const { query, definitions, mapper } = makeService();
    const resRow = makeRow({ bindings: [{ targetKind: 'resource_type', targetId: RT_1 }] });
    const otherRow = makeRow({ id: '22222222-2222-4222-8222-222222222222' });
    definitions.list.mockResolvedValue([resRow, otherRow]);

    await query.list('resource');
    expect(mapper.toDtos).toHaveBeenCalledWith([resRow], undefined, undefined);

    const defDto = {
      id: FIELD_ID,
      type: 'text',
      bindings: {
        processTypeIds: [],
        projectTypeIds: [],
        nodeKindIds: [],
        registryIds: [],
        resourceTypeIds: [RT_1],
        employeeCard: false,
      },
    } as unknown as CustomFieldDefinition;
    const registry = new CustomFieldRegistryProvider(
      { list: vi.fn(async () => []) } as never,
      { toDtos: vi.fn(async () => [defDto]) } as never,
      { validate: vi.fn(async () => []) } as never,
      { resolve: vi.fn(async () => ({})) } as never,
      { hydrateMany: vi.fn(async () => []) } as never,
      { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );

    const match = await registry.definitions({ target: { kind: 'resource_type', id: RT_1 } });
    expect(match.map((d) => d.id)).toEqual([FIELD_ID]);
    expect(await registry.definitions({ target: { kind: 'resource_type', id: RT_2 } })).toEqual([]);
  });
});
