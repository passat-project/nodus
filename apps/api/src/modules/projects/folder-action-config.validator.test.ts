import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type { RegistryReader } from '../registries/ports/registry-reader.port.js';
import { assertNodeKindRegistriesAllowed } from './folder-action-config.validator.js';

const REG_ID = '00000000-0000-4000-8000-000000000099';
const TX = {} as TransactionClient;

describe('assertNodeKindRegistriesAllowed (#865)', () => {
  it('без workflow.manage запрещает шаги, records-условия и показатели на закрытый реестр (403)', async () => {
    const registries = {
      existsActive: vi.fn(async () => true),
      canAccessRegistryAction: vi.fn(async () => false),
      canViewRegistry: vi.fn(async () => false),
    } as unknown as RegistryReader;
    const editor = { id: 'u1', permissions: [Permission.PROJECT_SETUP_MANAGE] };
    const actions = [
      {
        id: 'act-1',
        rules: {
          conditions: [
            {
              kind: 'records',
              query: {
                subject: { kind: 'registry_rows', registryId: REG_ID, scope: 'all' },
                where: [],
                quantifier: 'any',
              },
            },
          ],
          validators: [],
          steps: [{ kind: 'add_registry_row', registryId: REG_ID, writes: [], form: false }],
        },
      },
    ];
    await expect(
      assertNodeKindRegistriesAllowed(registries, TX, { actions: actions as never }, editor),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    const indicators = [{ id: 'ind-1', source: { kind: 'registry_rows', registryId: REG_ID } }];
    await expect(
      assertNodeKindRegistriesAllowed(registries, TX, { indicators: indicators as never }, editor),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    (registries.canAccessRegistryAction as ReturnType<typeof vi.fn>).mockResolvedValue(true);
    await expect(
      assertNodeKindRegistriesAllowed(
        registries,
        TX,
        { actions: actions as never, indicators: indicators as never },
        editor,
      ),
    ).resolves.toBeUndefined();
  });

  it('с workflow.manage проверяет активность реестра (422 при архивном/несуществующем)', async () => {
    const registries = {
      existsActive: vi.fn(async () => false),
      canAccessRegistryAction: vi.fn(async () => false),
      canViewRegistry: vi.fn(async () => false),
    } as unknown as RegistryReader;
    const admin = { id: 'u2', permissions: [Permission.WORKFLOW_MANAGE] };
    const indicators = [{ id: 'ind-1', source: { kind: 'registry_rows', registryId: REG_ID } }];
    await expect(
      assertNodeKindRegistriesAllowed(registries, TX, { indicators: indicators as never }, admin),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  });

  it('без workflow.manage ловит target.where по ind.* и Formula AST ref_field на закрытый реестр (403)', async () => {
    const IND_ID = '00000000-0000-4000-8000-000000000077';
    const registries = {
      existsActive: vi.fn(async () => true),
      canAccessRegistryAction: vi.fn(async () => false),
      canViewRegistry: vi.fn(async () => false),
    } as unknown as RegistryReader;
    const editor = { id: 'u1', permissions: [Permission.PROJECT_SETUP_MANAGE] };
    const existingIndicators = [
      { id: IND_ID, source: { kind: 'registry_rows', registryId: REG_ID } },
    ];
    const actionsWithTargetWhere = [
      {
        id: 'act-target',
        rules: {
          conditions: [],
          validators: [],
          steps: [
            {
              kind: 'set_fields',
              target: {
                subject: { kind: 'self' },
                where: [{ field: `ind.${IND_ID}`, op: 'filled' }],
              },
              writes: [],
            },
          ],
        },
      },
    ];
    await expect(
      assertNodeKindRegistriesAllowed(
        registries,
        TX,
        {
          actions: actionsWithTargetWhere as never,
          existingIndicators: existingIndicators as never,
        },
        editor,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    // Formula AST ref_field с числовым номером атрибута registry_row.
    const customFields = {
      definitions: vi.fn(async () => [
        { id: 'cf-1', number: 15, type: 'registry_row', settings: { registryId: REG_ID } },
      ]),
    };
    const actionsWithAstRef = [
      {
        id: 'act-ast',
        rules: {
          conditions: [
            {
              kind: 'formula',
              formula: { kind: 'field', source: { kind: 'ref_field', field: 15 }, number: 1 },
            },
          ],
          validators: [],
          steps: [],
        },
      },
    ];
    await expect(
      assertNodeKindRegistriesAllowed(
        registries,
        TX,
        { actions: actionsWithAstRef as never, customFields: customFields as never },
        editor,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('без workflow.manage запрещает правку/копирование показателей folder_tasks с закрытыми/restricted типами задач (403, #469)', async () => {
    const CLOSED_TYPE = '00000000-0000-4000-8000-000000000501';
    const RESTRICTED_TYPE = '00000000-0000-4000-8000-000000000502';
    const registries = {
      existsActive: vi.fn(async () => true),
      canAccessRegistryAction: vi.fn(async () => true),
      canViewRegistry: vi.fn(async () => true),
    } as unknown as RegistryReader;
    const editor = { id: 'u1', permissions: [Permission.PROJECT_SETUP_MANAGE] };
    const catalog = {
      isTypeVisibleFor: vi.fn(async (tid: string) => tid !== CLOSED_TYPE),
      taskVisibilityScope: vi.fn(async () => ({
        restrictedTypeIds: [RESTRICTED_TYPE],
        fullAccessTypeIds: [],
      })),
    };
    const closedInd = [{ id: 'ind-t1', source: { kind: 'folder_tasks', typeIds: [CLOSED_TYPE] } }];
    await expect(
      assertNodeKindRegistriesAllowed(
        registries,
        TX,
        { indicators: closedInd as never, catalog: catalog as never },
        editor,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    const restrictedInd = [
      { id: 'ind-t2', source: { kind: 'folder_tasks', typeIds: [RESTRICTED_TYPE] } },
    ];
    await expect(
      assertNodeKindRegistriesAllowed(
        registries,
        TX,
        { indicators: restrictedInd as never, catalog: catalog as never },
        editor,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    // Закрытый тип в `where` (`type_is`) и в `aggregate.match` (`type_in`) также блокируется.
    const whereClosedInd = [
      {
        id: 'ind-t3',
        kind: 'summary',
        source: { kind: 'folder_tasks', typeIds: [] },
        where: [{ kind: 'type_is', typeId: CLOSED_TYPE }],
        aggregate: { fn: 'count' },
      },
    ];
    await expect(
      assertNodeKindRegistriesAllowed(
        registries,
        TX,
        { indicators: whereClosedInd as never, catalog: catalog as never },
        editor,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    const matchRestrictedInd = [
      {
        id: 'ind-t4',
        kind: 'summary',
        source: { kind: 'folder_tasks', typeIds: [] },
        where: [],
        aggregate: { fn: 'ratio', match: [{ kind: 'type_in', typeIds: [RESTRICTED_TYPE] }] },
      },
    ];
    await expect(
      assertNodeKindRegistriesAllowed(
        registries,
        TX,
        { indicators: matchRestrictedInd as never, catalog: catalog as never },
        editor,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    // Fail-closed при отсутствии `taskVisibilityScope` в порту каталога.
    await expect(
      assertNodeKindRegistriesAllowed(
        registries,
        TX,
        {
          indicators: restrictedInd as never,
          catalog: { isTypeVisibleFor: vi.fn(async () => true) } as never,
        },
        editor,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    // Закрытый/неизвестный `stage_is` и отсутствие `taskTypeIdsByStageIds` блокируются fail-closed.
    const CLOSED_STAGE = '00000000-0000-4000-8000-000000000791';
    const UNKNOWN_STAGE = '00000000-0000-4000-8000-000000000792';
    const stageCatalog = {
      ...catalog,
      taskTypeIdsByStageIds: vi.fn(
        async () => new Map([[CLOSED_STAGE, ['pub-type', CLOSED_TYPE]]]),
      ),
    };
    const stageInd = [
      {
        id: 'ind-t5',
        kind: 'summary',
        source: { kind: 'folder_tasks', typeIds: [] },
        where: [{ kind: 'stage_is', stageId: CLOSED_STAGE }],
        aggregate: { fn: 'count' },
      },
    ];
    await expect(
      assertNodeKindRegistriesAllowed(
        registries,
        TX,
        { indicators: stageInd as never, catalog: stageCatalog as never },
        editor,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    const unknownStageInd = [
      {
        id: 'ind-t6',
        kind: 'summary',
        source: { kind: 'folder_tasks', typeIds: [] },
        where: [{ kind: 'stage_is', stageId: UNKNOWN_STAGE }],
        aggregate: { fn: 'count' },
      },
    ];
    await expect(
      assertNodeKindRegistriesAllowed(
        registries,
        TX,
        { indicators: unknownStageInd as never, catalog: stageCatalog as never },
        editor,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    await expect(
      assertNodeKindRegistriesAllowed(
        registries,
        TX,
        { indicators: stageInd as never, catalog: catalog as never },
        editor,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    const admin = { id: 'u2', permissions: [Permission.WORKFLOW_MANAGE] };
    await expect(
      assertNodeKindRegistriesAllowed(
        registries,
        TX,
        { indicators: closedInd as never, catalog: catalog as never },
        admin,
      ),
    ).resolves.toBeUndefined();
  });
});
