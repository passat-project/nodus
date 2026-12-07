import { describe, expect, it, vi } from 'vitest';
import { Permission, type TaskTemplate } from '@nodus/contracts';

import { filterAllowedTaskTemplatesForEditor } from './template-access.helper.js';

const TYPE_OPEN = '00000000-0000-4000-8000-000000000011';
const TYPE_HIDDEN = '00000000-0000-4000-8000-000000000012';
const TYPE_RESTRICTED = '00000000-0000-4000-8000-000000000013';
const REG_CLOSED = '00000000-0000-4000-8000-000000000091';
const REG_OPEN = '00000000-0000-4000-8000-000000000092';

function makeTpl(id: string, typeId: string, extra: Record<string, unknown> = {}): TaskTemplate {
  return {
    id,
    typeId,
    name: `Шаблон ${id}`,
    title: { kind: 'text', text: 'Задача' },
    description: null,
    assignee: { kind: 'ask' },
    deadline: null,
    fields: [],
    archivedAt: null,
    sortOrder: 0,
    ...extra,
  } as unknown as TaskTemplate;
}

describe('filterAllowedTaskTemplatesForEditor (#856, #865)', () => {
  const editor = { id: 'u1', permissions: [Permission.PROJECT_SETUP_MANAGE] };
  const admin = { id: 'u2', permissions: [Permission.WORKFLOW_MANAGE] };
  const types = {
    findByIds: vi.fn(async () => [
      { id: TYPE_OPEN, category: 'task', archivedAt: null, creatable: true, config: {} },
      {
        id: TYPE_HIDDEN,
        category: 'task',
        archivedAt: null,
        creatable: true,
        config: {
          access: {
            view: ['00000000-0000-4000-8000-0000000000aa'],
            create: null,
          },
        },
      },
      {
        id: TYPE_RESTRICTED,
        category: 'task',
        archivedAt: null,
        creatable: true,
        config: {
          access: {
            view: null,
            create: null,
            taskVisibility: 'restricted',
            taskVisibilityRoles: ['00000000-0000-4000-8000-0000000000aa'],
          },
        },
      },
    ]),
  };
  const membership = {
    effectiveRoles: vi.fn(async () => []),
  };
  const registries = {
    canAccessRegistryAction: vi.fn(async (regId: string) => regId === REG_OPEN),
    canViewRegistry: vi.fn(async (regId: string) => regId === REG_OPEN),
  };
  const customFields = {
    definitions: vi.fn(async () => [
      { id: 'cf-reg', number: 77, type: 'registry_row', settings: { registryId: REG_CLOSED } },
    ]),
  };

  it('без workflow.manage отфильтровывает шаблоны скрытых/restricted типов и с закрытыми реестрами в формулах', async () => {
    const tpls = [
      makeTpl('t-open', TYPE_OPEN),
      makeTpl('t-hidden', TYPE_HIDDEN),
      makeTpl('t-restricted', TYPE_RESTRICTED),
      makeTpl('t-closed-lookup', TYPE_OPEN, {
        title: { kind: 'registry_lookup', registryId: REG_CLOSED, scope: 'all', where: [] },
      }),
      makeTpl('t-closed-ref', TYPE_OPEN, {
        title: { kind: 'field', source: { kind: 'ref_field', field: 77 }, number: 1 },
      }),
      makeTpl('t-open-lookup', TYPE_OPEN, {
        title: { kind: 'registry_lookup', registryId: REG_OPEN, scope: 'all', where: [] },
      }),
    ];

    const filtered = await filterAllowedTaskTemplatesForEditor(
      {
        types: types as never,
        membership: membership as never,
        registries: registries as never,
        customFields: customFields as never,
      },
      tpls,
      editor,
    );
    expect(filtered.map((t) => t.id)).toEqual(['t-open', 't-open-lookup']);

    // С workflow.manage возвращаются все шаблоны без фильтрации.
    const all = await filterAllowedTaskTemplatesForEditor(
      { types: types as never, membership: membership as never },
      tpls,
      admin,
    );
    expect(all).toHaveLength(tpls.length);
  });
});
