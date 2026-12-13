import { describe, expect, it, vi } from 'vitest';
import type { CreateCustomFieldBody } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { ConditionRecordsProvider } from './ports/condition-records.provider.js';
import { assertTargetsBindable, bindingRowKind } from './definitions/binding-targets.js';
import {
  assertBindingsUsable,
  assertSettingsUsable,
  cleanRemovedFormSlots,
  createBindings,
  replaceBindings,
} from './definitions/definition-guards.js';
import { CustomFieldRefsHydrator } from './values/refs-hydrator.js';
import { CustomFieldValueValidator } from './values/value-validator.js';

const REG_ID = '00000000-0000-4000-8000-000000000501';
const ROW_1 = '00000000-0000-4000-8000-000000000502';
const ROW_2 = '00000000-0000-4000-8000-000000000503';
const FIELD_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_ID = '00000000-0000-4000-8000-000000000504';
const NODE_ID = '00000000-0000-4000-8000-000000000505';
const ACTOR = { id: '00000000-0000-4000-8000-000000000506', permissions: [] };
const TX = {} as TransactionClient;

describe('интеграция реестров в custom-fields (#636)', () => {
  it('ConditionRecordsProvider: selection(registry_rows/ref_field), hostRow и visibleOf для registry_row', async () => {
    const formulaRow = {
      kind: 'registry_row' as const,
      id: ROW_1,
      values: { [FIELD_ID]: ROW_2 },
      system: { title: 'Строка 1' },
      projectId: PROJECT_ID,
      parentId: null,
      nodeId: NODE_ID,
      placeId: REG_ID,
      confidential: false,
    };
    const registries = {
      record: vi.fn(async (id: string) =>
        id === ROW_1 ? formulaRow : { ...formulaRow, id: ROW_2, system: { title: '' } },
      ),
      rowsInScope: vi.fn(async () => [formulaRow]),
    };
    const registryReader = {
      rowRefsFor: vi.fn(async () => [{ id: ROW_1, registryId: REG_ID, name: 'Строка 1' }]),
    };
    const registry = {
      definitions: vi.fn(async () => [{ id: FIELD_ID, type: 'registry_row', settings: {} }]),
    };

    const provider = new ConditionRecordsProvider(
      {} as never,
      {} as never,
      {} as never,
      { refsFor: vi.fn(async () => []) } as never,
      registry as never,
      registries as never,
      registryReader as never,
    );

    // Хозяин registry_row читается через registries.record и выбирает registry_rows + ref_field.
    const selRows = await provider.selection(
      { kind: 'registry_row', id: ROW_1 },
      { kind: 'registry_rows', registryId: REG_ID, scope: 'project' },
      TX,
    );
    expect(registries.rowsInScope).toHaveBeenCalledWith(
      REG_ID,
      'project',
      { hostKind: 'registry_row', hostId: ROW_1, projectId: PROJECT_ID, nodeId: NODE_ID },
      { limit: 501, unrestricted: true, isolateHostProject: true },
      TX,
    );
    expect(selRows.records[0]).toMatchObject({ kind: 'registry_row', id: ROW_1, name: 'Строка 1' });

    const selRef = await provider.selection(
      { kind: 'registry_row', id: ROW_1 },
      { kind: 'ref_field', field: `cf.${FIELD_ID}` },
      TX,
    );
    expect(selRef.records[0]).toMatchObject({ kind: 'registry_row', id: ROW_2, name: ROW_2 });

    // visibleOf отбирает только доступные актору строки реестра.
    const visible = await provider.visibleOf([selRows.records[0]!, selRef.records[0]!], ACTOR, TX);
    expect([...visible]).toEqual([ROW_1]);
  });

  it('binding-targets и definition-guards: registry-kind привязки, настройки и очистка форм', async () => {
    expect(bindingRowKind('registry-kind')).toBe('registry_kind');

    const registries = {
      listRefs: vi.fn(async () => [{ id: REG_ID, name: 'Реестр', archivedAt: null }]),
      existsActive: vi.fn(async (id: string) => id === REG_ID),
      removeFieldFromForms: vi.fn(async () => undefined),
    };
    const catalog = { typeRefs: vi.fn(async () => []) } as never;
    const targets = {
      projectTypes: vi.fn(async () => []),
      nodeKinds: vi.fn(async () => []),
    } as never;

    await expect(
      assertTargetsBindable(catalog, targets, 'registry-kind', [REG_ID], {
        registries: registries as never,
      }),
    ).resolves.toBeUndefined();
    await expect(
      assertTargetsBindable(catalog, targets, 'registry-kind', [ROW_2], {
        registries: registries as never,
      }),
    ).rejects.toThrow('Registry not found');
    await expect(
      assertTargetsBindable(catalog, targets, 'registry-kind', [REG_ID]),
    ).rejects.toThrow('Registry not found');

    // Глобальной переменной запрещены привязки к реестрам.
    expect(() =>
      createBindings({
        isCompany: true,
        bindings: {
          processTypeIds: [],
          projectTypeIds: [],
          nodeKindIds: [],
          registryIds: [REG_ID],
          resourceTypeIds: [],
          employeeCard: false,
        },
      } as unknown as CreateCustomFieldBody),
    ).toThrow('Company variable cannot have bindings');

    await assertBindingsUsable(
      catalog,
      targets,
      { processTypeIds: [], projectTypeIds: [], nodeKindIds: [], registryIds: [REG_ID] },
      { registries: registries as never },
    );

    const definitions = { replaceTargets: vi.fn(async () => undefined) };
    await replaceBindings(
      definitions as never,
      FIELD_ID,
      { processTypeIds: [], projectTypeIds: [], nodeKindIds: [], registryIds: [REG_ID] },
      TX,
    );
    expect(definitions.replaceTargets).toHaveBeenCalledWith(
      FIELD_ID,
      'registry_kind',
      [REG_ID],
      TX,
    );

    await expect(
      assertSettingsUsable(
        {} as never,
        'registry_row',
        undefined,
        undefined,
        'missing',
        registries as never,
      ),
    ).rejects.toThrow('Registry not found or archived');
    await expect(
      assertSettingsUsable(
        {} as never,
        'registry_row',
        undefined,
        undefined,
        REG_ID,
        registries as never,
      ),
    ).resolves.toBeUndefined();

    // Снятие привязки registry_kind чистит форму реестра.
    await cleanRemovedFormSlots(
      { removeFieldFromForm: vi.fn(async () => undefined) } as never,
      { id: FIELD_ID, bindings: [{ targetKind: 'registry_kind', targetId: REG_ID }] } as never,
      {
        processTypeIds: [],
        projectTypeIds: [],
        nodeKindIds: [],
        registryIds: [],
        resourceTypeIds: [],
        employeeCard: false,
      },
      ACTOR.id,
      TX,
      undefined,
      registries as never,
    );
    expect(registries.removeFieldFromForms).toHaveBeenCalledWith(FIELD_ID, [REG_ID], TX);
  });

  it('CustomFieldRefsHydrator: гидрация registry_row ставит archived: !regRow', async () => {
    const registries = {
      rowRefsFor: vi.fn(async () => [{ id: ROW_1, registryId: REG_ID, name: 'Строка 1' }]),
    };
    const hydrator = new CustomFieldRefsHydrator(
      { findRefs: vi.fn(async () => []), filterActiveUserIds: vi.fn(async () => []) } as never,
      { departmentRefs: vi.fn(async () => []) } as never,
      { itemRefs: vi.fn(async () => []) } as never,
      { refs: vi.fn(async () => []), activeRef: vi.fn(async () => null) } as never,
      { refsFor: vi.fn(async () => []) } as never,
      { refs: vi.fn(async () => []), visibleForMany: vi.fn(async () => new Set()) } as never,
      { refs: vi.fn(async () => []), visibleForMany: vi.fn(async () => new Set()) } as never,
      { refs: vi.fn(async () => []), visibleForMany: vi.fn(async () => new Set()) } as never,
      registries as never,
    );

    const refs = await hydrator.hydrateMany(
      [{ id: FIELD_ID, type: 'registry_row' }],
      [{ [FIELD_ID]: ROW_1 }, { [FIELD_ID]: ROW_2 }],
      ACTOR,
      TX,
    );

    expect(registries.rowRefsFor).toHaveBeenCalledWith(ACTOR, [ROW_1, ROW_2], TX);
    expect(refs).toEqual([
      { kind: 'registry_row', id: ROW_1, name: 'Строка 1', avatarUrl: null, archived: false },
      { kind: 'registry_row', id: ROW_2, name: null, avatarUrl: null, archived: true },
    ]);
  });

  it('CustomFieldValueValidator: проверяет видимость ссылки registry_row и отклоняет без актора', async () => {
    const registries = {
      rowVisibleFor: vi.fn(async (rowId: string) => rowId === ROW_1),
    };
    const validator = new CustomFieldValueValidator(
      { findRefs: vi.fn(async () => []), filterActiveUserIds: vi.fn(async () => []) } as never,
      { departmentRefs: vi.fn(async () => []) } as never,
      { itemRefs: vi.fn(async () => []), dictionaryRefs: vi.fn(async () => []) } as never,
      { activeRefs: vi.fn(async () => []) } as never,
      { freshViewScopeFor: vi.fn(async () => ({ visibleProjectIds: [] })) } as never,
      { visibleForMany: vi.fn(async () => new Set()) } as never,
      { visibleForMany: vi.fn(async () => new Set()) } as never,
      { visibleForMany: vi.fn(async () => new Set()) } as never,
      registries as never,
    );
    const defs = [
      { id: FIELD_ID, type: 'registry_row' as const, settings: { registryId: REG_ID } },
    ];

    await expect(validator.validate(defs, { [FIELD_ID]: ROW_1 }, TX, ACTOR)).resolves.toEqual([]);
    await expect(validator.validate(defs, { [FIELD_ID]: ROW_2 }, TX, ACTOR)).resolves.toEqual([
      { fieldId: FIELD_ID, reason: 'not_found', message: 'Registry row not found or not visible' },
    ]);
    await expect(validator.validate(defs, { [FIELD_ID]: ROW_1 }, TX)).resolves.toEqual([
      { fieldId: FIELD_ID, reason: 'not_found', message: 'Record not found or not visible' },
    ]);
  });
});
