import { describe, expect, it, vi } from 'vitest';

import { CustomFieldValueValidator, type DefinitionFacts } from './value-validator.js';

const ACTOR = { id: 'u-actor', permissions: [] as string[] };
const P_ACTIVE = '11111111-1111-4111-8111-111111111111';
const P_ARCHIVED = '22222222-2222-4222-8222-222222222222';
const P_REJECTED = '33333333-3333-4333-8333-333333333333';
const P_SECRET = '44444444-4444-4444-8444-444444444444';
const REG_ID = '55555555-5555-4555-8555-555555555555';
const ROW_1 = '66666666-6666-4666-8666-666666666661';
const ROW_2 = '66666666-6666-4666-8666-666666666662';

function makeValidator() {
  const projects = {
    freshViewScopeFor: vi.fn(async () => ({
      visibleProjectIds: [P_ACTIVE, P_ARCHIVED, P_REJECTED],
      hiddenProjectIds: [P_SECRET],
    })),
    filterMatchingIds: vi.fn(
      async (ids: readonly string[]) => new Set(ids.filter((id) => id === P_ACTIVE)),
    ),
  };
  const registries = {
    rowVisibleFor: vi.fn(async () => false),
    rowsVisibleFor: vi.fn(async (ids: readonly string[]) => new Set(ids)),
    filterMatchingIds: vi.fn(async (ids: readonly string[]) => new Set(ids)),
  };

  const validator = new CustomFieldValueValidator(
    { findRefs: vi.fn(async () => []), filterActiveUserIds: vi.fn(async () => []) } as never,
    { departmentRefs: vi.fn(async () => []) } as never,
    { itemRefs: vi.fn(async () => []), dictionaryRefs: vi.fn(async () => []) } as never,
    { activeRefs: vi.fn(async () => []) } as never,
    projects as never,
    { visibleForMany: vi.fn(async () => new Set()), refs: vi.fn(async () => []) } as never,
    { visibleForMany: vi.fn(async () => new Set()), refs: vi.fn(async () => []) } as never,
    { visibleForMany: vi.fn(async () => new Set()), refs: vi.fn(async () => []) } as never,
    registries as never,
  );

  return { validator, projects, registries };
}

describe('CustomFieldValueValidator: множественность + filterTree + preservedIds (#1748/#1749)', () => {
  const projDef: DefinitionFacts = {
    id: 'f-proj',
    type: 'project',
    settings: {
      multiple: true,
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'archived', op: 'eq', value: false }],
      },
    },
  };

  it('отклоняет новый проект, не прошедший filterTree, с причиной filter_mismatch', async () => {
    const { validator } = makeValidator();
    const issues = await validator.validate(
      [projDef],
      { 'f-proj': [P_ACTIVE, P_REJECTED] },
      undefined,
      ACTOR,
    );
    expect(issues).toEqual([
      expect.objectContaining({ fieldId: 'f-proj', reason: 'filter_mismatch' }),
    ]);
  });

  it('разрешает сохранять архивный preservedId вместе с новым активным проектом', async () => {
    const { validator, projects } = makeValidator();
    const issues = await validator.validate(
      [projDef],
      { 'f-proj': [P_ARCHIVED, P_ACTIVE] },
      undefined,
      ACTOR,
      { preservedIdsByField: new Map([['f-proj', new Set([P_ARCHIVED])]]) },
    );
    expect(issues).toEqual([]);
    // В filterMatchingIds передаётся только вновь добавляемый P_ACTIVE, без P_ARCHIVED.
    expect(projects.filterMatchingIds).toHaveBeenCalledWith([P_ACTIVE], expect.anything());
  });

  it('секретный проект отклоняется как not_found (права доступа выше filterTree, I8)', async () => {
    const { validator } = makeValidator();
    const issues = await validator.validate([projDef], { 'f-proj': [P_SECRET] }, undefined, ACTOR);
    expect(issues).toEqual([expect.objectContaining({ fieldId: 'f-proj', reason: 'not_found' })]);
  });

  it('проверяет множественные строки реестра одним батчем rowsVisibleFor без N+1', async () => {
    const { validator, registries } = makeValidator();
    const regDef: DefinitionFacts = {
      id: 'f-reg',
      type: 'registry_row',
      settings: { registryId: REG_ID, multiple: true },
    };
    const issues = await validator.validate(
      [regDef],
      { 'f-reg': [ROW_1, ROW_2] },
      undefined,
      ACTOR,
    );
    expect(issues).toEqual([]);
    expect(registries.rowsVisibleFor).toHaveBeenCalledTimes(1);
    expect(registries.rowVisibleFor).not.toHaveBeenCalled();
  });
});
