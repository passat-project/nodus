import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser, type NodeKind } from '@nodus/contracts';

import { FolderIndicatorHydratorService } from './folder-indicator-hydrator.service.js';

const REG_CLOSED = '00000000-0000-4000-8000-000000000091';
const REG_OPEN = '00000000-0000-4000-8000-000000000092';
const IND_CLOSED = '00000000-0000-4000-8000-000000000081';
const CF_REG_ROW = '00000000-0000-4000-8000-000000000071';

function makeUser(permissions: Permission[]): AuthUser {
  return { id: 'u1', email: 'u1@nodus.by', displayName: 'Тест', permissions } as AuthUser;
}

function makeKind(): NodeKind {
  return {
    id: 'nk-1',
    name: 'Вид',
    icon: 'folder',
    color: 'blue',
    archivedAt: null,
    form: { fields: [] },
    indicators: [
      {
        id: IND_CLOSED,
        name: 'Закрытый показатель',
        source: { kind: 'registry_rows', registryId: REG_CLOSED },
      } as never,
    ],
    actions: [
      {
        id: 'act-closed-step',
        name: 'С шагом в закрытый',
        display: 'secondary',
        sortOrder: 0,
        rules: {
          deciders: [],
          conditions: [],
          validators: [],
          steps: [{ kind: 'add_registry_row', registryId: REG_CLOSED, writes: [], form: false }],
        },
        form: { enabled: false, fields: [], comment: 'hidden' },
      } as never,
      {
        id: 'act-closed-ind',
        name: 'С предикатом по скрытому показателю',
        display: 'secondary',
        sortOrder: 1,
        rules: {
          deciders: [],
          conditions: [
            {
              kind: 'records',
              query: {
                subject: { kind: 'self' },
                where: [{ field: `ind.${IND_CLOSED}`, op: 'filled' }],
                quantifier: 'any',
              },
            },
          ],
          validators: [],
          steps: [],
        },
        form: { enabled: false, fields: [], comment: 'hidden' },
      } as never,
      {
        id: 'act-closed-ast',
        name: 'С Formula AST ref_field на закрытый реестр',
        display: 'secondary',
        sortOrder: 2,
        rules: {
          deciders: [],
          conditions: [
            {
              kind: 'formula',
              formula: { kind: 'field', source: { kind: 'ref_field', field: 42 }, number: 7 },
            },
          ],
          validators: [],
          steps: [],
        },
        form: { enabled: false, fields: [], comment: 'hidden' },
      } as never,
      {
        id: 'act-open',
        name: 'Открытое действие',
        display: 'secondary',
        sortOrder: 3,
        rules: {
          deciders: [],
          conditions: [],
          validators: [],
          steps: [{ kind: 'add_registry_row', registryId: REG_OPEN, writes: [], form: false }],
        },
        form: { enabled: false, fields: [], comment: 'hidden' },
      } as never,
    ],
  };
}

describe('FolderIndicatorHydratorService.sanitizeKindsForUser (#865)', () => {
  it('для project.setup.manage без workflow.manage скрывает показатели и маскирует действия на закрытый реестр', async () => {
    const registries = {
      canViewRegistry: vi.fn(async (regId: string) => regId === REG_OPEN),
    };
    const customFields = {
      definitions: vi.fn(async () => [
        {
          id: CF_REG_ROW,
          number: 42,
          type: 'registry_row',
          settings: { registryId: REG_CLOSED },
        },
      ]),
    };
    const service = new FolderIndicatorHydratorService(
      { stagesByIds: vi.fn(async () => []) } as never,
      { findRefs: vi.fn(async () => []) } as never,
      registries as never,
      undefined,
      customFields as never,
    );

    const [sanitized] = await service.sanitizeKindsForUser(
      makeUser([Permission.PROJECT_SETUP_MANAGE]),
      [makeKind()],
    );

    // Закрытый показатель скрыт, три действия с закрытым реестром замаскированы, открытое сохранено.
    expect(sanitized!.indicators).toEqual([]);
    const byId = new Map((sanitized!.actions ?? []).map((a) => [a.id, a]));
    expect(byId.get('act-closed-step')?.rules.steps).toEqual([]);
    expect(byId.get('act-closed-ind')?.rules.conditions).toEqual([]);
    expect(byId.get('act-closed-ast')?.rules.conditions).toEqual([]);
    expect(byId.get('act-open')?.rules.steps).toHaveLength(1);

    // С workflow.manage + project.setup.manage каталог отдаётся без маскировки.
    const [full] = await service.sanitizeKindsForUser(
      makeUser([Permission.PROJECT_SETUP_MANAGE, Permission.WORKFLOW_MANAGE]),
      [makeKind()],
    );
    expect(full!.indicators).toHaveLength(1);
    expect(full!.actions?.find((a) => a.id === 'act-closed-step')?.rules.steps).toHaveLength(1);

    // Действие с create_tasks по недоступному шаблону маскируется (fail-closed без workflow.manage).
    const tplKind = {
      ...makeKind(),
      actions: [
        {
          id: 'act-tpl-closed',
          name: 'Создать закрытую',
          display: 'primary' as const,
          sortOrder: 0,
          rules: {
            deciders: [],
            conditions: [],
            validators: [],
            steps: [
              {
                kind: 'create_tasks' as const,
                templateId: '00000000-0000-4000-8000-000000000999',
                place: { kind: 'same_folder' as const },
              },
            ],
          },
          form: { enabled: false, fields: [], comment: 'hidden' as const },
        },
      ],
    };
    const [tplSanitized] = await service.sanitizeKindsForUser(
      makeUser([Permission.PROJECT_SETUP_MANAGE]),
      [tplKind as never],
    );
    expect(tplSanitized!.actions?.[0]?.rules.steps).toEqual([]);

    // Fail-closed: без customFields действие с ref_field маскируется.
    const noCfService = new FolderIndicatorHydratorService(
      { stagesByIds: vi.fn(async () => []) } as never,
      { findRefs: vi.fn(async () => []) } as never,
      registries as never,
    );
    const [noCfSanitized] = await noCfService.sanitizeKindsForUser(
      makeUser([Permission.PROJECT_SETUP_MANAGE]),
      [makeKind()],
    );
    expect(
      noCfSanitized!.actions?.find((a) => a.id === 'act-closed-ast')?.rules.conditions,
    ).toEqual([]);
  });

  it('hiddenIndicatorIds скрывает показатели folder_tasks для restricted/закрытых типов (mixed, where, aggregate.match и fail-closed, #469)', async () => {
    const PUBLIC_TYPE = '00000000-0000-4000-8000-000000000600';
    const RESTRICTED_TYPE = '00000000-0000-4000-8000-000000000601';
    const CLOSED_TYPE = '00000000-0000-4000-8000-000000000609';
    const IND_MIXED = '00000000-0000-4000-8000-000000000602';
    const IND_WHERE = '00000000-0000-4000-8000-000000000603';
    const IND_MATCH = '00000000-0000-4000-8000-000000000604';
    const IND_PUBLIC = '00000000-0000-4000-8000-000000000605';
    const kindWithRestrictedTask = {
      ...makeKind(),
      indicators: [
        {
          id: IND_MIXED,
          kind: 'summary',
          name: 'Смешанная сводка',
          source: { kind: 'folder_tasks', typeIds: [PUBLIC_TYPE, RESTRICTED_TYPE] },
          where: [],
          aggregate: { fn: 'count' },
        },
        {
          id: IND_WHERE,
          kind: 'summary',
          name: 'Фильтр по закрытому типу',
          source: { kind: 'folder_tasks', typeIds: [] },
          where: [{ kind: 'type_is', typeId: CLOSED_TYPE }],
          aggregate: { fn: 'count' },
        },
        {
          id: IND_MATCH,
          kind: 'summary',
          name: 'Доля закрытого типа',
          source: { kind: 'folder_tasks', typeIds: [] },
          where: [],
          aggregate: { fn: 'ratio', match: [{ kind: 'type_in', typeIds: [RESTRICTED_TYPE] }] },
        },
        {
          id: IND_PUBLIC,
          kind: 'summary',
          name: 'Открытая сводка',
          source: { kind: 'folder_tasks', typeIds: [PUBLIC_TYPE] },
          where: [],
          aggregate: { fn: 'count' },
        },
      ],
    } as never;
    const svc = new FolderIndicatorHydratorService(
      {
        stagesByIds: vi.fn(async () => []),
        isTypeVisibleFor: vi.fn(async (tid: string) => tid !== CLOSED_TYPE),
        taskVisibilityScope: vi.fn(async () => ({
          restrictedTypeIds: [RESTRICTED_TYPE],
          fullAccessTypeIds: [],
        })),
      } as never,
      { findRefs: vi.fn(async () => []) } as never,
    );
    const hidden = await svc.hiddenIndicatorIds(makeUser([]), [kindWithRestrictedTask]);
    expect(hidden.has(IND_MIXED)).toBe(true);
    expect(hidden.has(IND_WHERE)).toBe(true);
    expect(hidden.has(IND_MATCH)).toBe(true);
    expect(hidden.has(IND_PUBLIC)).toBe(false);

    // Fail-closed: без `taskVisibilityScope` скрываются все показатели со ссылками на типы задач.
    const partialCatalogSvc = new FolderIndicatorHydratorService(
      {
        stagesByIds: vi.fn(async () => []),
        isTypeVisibleFor: vi.fn(async () => true),
      } as never,
      { findRefs: vi.fn(async () => []) } as never,
    );
    const hiddenPartial = await partialCatalogSvc.hiddenIndicatorIds(makeUser([]), [
      kindWithRestrictedTask,
    ]);
    expect(hiddenPartial.has(IND_PUBLIC)).toBe(true);
    expect(hiddenPartial.has(IND_MIXED)).toBe(true);

    const hiddenAdmin = await svc.hiddenIndicatorIds(makeUser([Permission.WORKFLOW_MANAGE]), [
      kindWithRestrictedTask,
    ]);
    expect(hiddenAdmin.size).toBe(0);
  });
});
