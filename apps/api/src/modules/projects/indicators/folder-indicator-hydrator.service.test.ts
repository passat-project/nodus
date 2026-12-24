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

  it('одинаковый action.id у двух видов папок не снимает маскировку + маскирует запрос вне проекта', async () => {
    const registries = {
      canViewRegistry: vi.fn(async (regId: string) => regId === REG_OPEN),
    };
    const service = new FolderIndicatorHydratorService(
      { stagesByIds: vi.fn(async () => []) } as never,
      { findRefs: vi.fn(async () => []) } as never,
      registries as never,
    );

    const kindWithClosed: NodeKind = {
      ...makeKind(),
      id: 'nk-closed',
      indicators: [],
      actions: [
        {
          id: 'shared-action-id',
          name: 'В закрытый реестр',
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
      ],
    };

    const kindWithOpen: NodeKind = {
      ...makeKind(),
      id: 'nk-open',
      indicators: [],
      actions: [
        {
          id: 'shared-action-id',
          name: 'В открытый реестр',
          display: 'secondary',
          sortOrder: 0,
          rules: {
            deciders: [],
            conditions: [],
            validators: [],
            steps: [{ kind: 'add_registry_row', registryId: REG_OPEN, writes: [], form: false }],
          },
          form: { enabled: false, fields: [], comment: 'hidden' },
        } as never,
        {
          id: 'act-outside-subject',
          name: 'Запрос задач проекта',
          display: 'secondary',
          sortOrder: 1,
          rules: {
            deciders: [],
            conditions: [
              {
                kind: 'records',
                query: {
                  subject: { kind: 'project_tasks' },
                  where: [],
                  quantifier: 'any',
                },
              },
            ],
            validators: [],
            steps: [],
          },
          form: { enabled: false, fields: [], comment: 'hidden' },
        } as never,
      ],
    };

    const [sanitizedClosed, sanitizedOpen] = await service.sanitizeKindsForUser(
      makeUser([Permission.PROJECT_SETUP_MANAGE]),
      [kindWithClosed, kindWithOpen],
    );

    // В nk-closed действие с тем же id замаскировано, в nk-open — сохранено; outside-subject замаскирован.
    expect(sanitizedClosed!.actions?.[0]?.rules.steps).toEqual([]);
    expect(
      sanitizedOpen!.actions?.find((a) => a.id === 'shared-action-id')?.rules.steps,
    ).toHaveLength(1);
    expect(
      sanitizedOpen!.actions?.find((a) => a.id === 'act-outside-subject')?.rules.conditions,
    ).toEqual([]);
  });
});
