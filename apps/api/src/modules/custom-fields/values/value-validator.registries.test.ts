import { describe, expect, it, vi } from 'vitest';
import type { CustomFieldSettings, CustomFieldType } from '@nodus/contracts';

import { CustomFieldValueValidator, type DefinitionFacts } from './value-validator.js';

const ACTOR = { id: 'u-1', permissions: [] };
const REG_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ROW_OK = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ROW_BAD = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const def = (
  id: string,
  type: CustomFieldType,
  settings: CustomFieldSettings = {},
): DefinitionFacts => ({ id, type, settings });

describe('CustomFieldValueValidator: registry_row и trusted (#636)', () => {
  it('проверяет видимость с актором и существование без actor-фильтра при trusted: true', async () => {
    const empty = {
      findRefs: vi.fn(async () => []),
      filterActiveUserIds: vi.fn(async () => []),
      departmentRefs: vi.fn(async () => []),
      itemRefs: vi.fn(async () => []),
      dictionaryRefs: vi.fn(async () => []),
      activeRefs: vi.fn(async () => []),
      freshViewScopeFor: vi.fn(async () => ({ visibleProjectIds: [], hiddenProjectIds: [] })),
      refs: vi.fn(async () => []),
      visibleForMany: vi.fn(async () => new Set<string>()),
    };
    const registries = {
      rowVisibleFor: vi.fn(async (rowId: string) => rowId === ROW_OK),
      rowExistsInRegistry: vi.fn(
        async (rowId: string, registryId: string) => rowId === ROW_OK && registryId === REG_ID,
      ),
    };
    const validator = new CustomFieldValueValidator(
      empty as never,
      empty as never,
      empty as never,
      empty as never,
      empty as never,
      empty as never,
      empty as never,
      empty as never,
      registries as never,
    );
    const field = def('f-reg', 'registry_row', { registryId: REG_ID });

    // Без актора и без trusted (умолчания) — отказ.
    expect((await validator.validate([field], { 'f-reg': ROW_OK }))[0]?.reason).toBe('not_found');

    // С актором — проверяется rowVisibleFor.
    expect(await validator.validate([field], { 'f-reg': ROW_OK }, undefined, ACTOR)).toEqual([]);
    expect(registries.rowVisibleFor).toHaveBeenCalledWith(ROW_OK, REG_ID, ACTOR, undefined);

    // С trusted: true (системная запись шага, даже если rowVisibleFor = false) — проверяется rowExistsInRegistry.
    registries.rowVisibleFor.mockResolvedValueOnce(false);
    expect(
      await validator.validate([field], { 'f-reg': ROW_OK }, undefined, ACTOR, { trusted: true }),
    ).toEqual([]);
    expect(registries.rowExistsInRegistry).toHaveBeenCalledWith(ROW_OK, REG_ID, undefined);

    // Несуществующая или чужая строка отклоняется даже при trusted: true.
    const bad = await validator.validate([field], { 'f-reg': ROW_BAD }, undefined, ACTOR, {
      trusted: true,
    });
    expect(bad[0]?.reason).toBe('not_found');

    // Точечный trustedFieldIds (SEC-3): доверенное поле проходит по rowExistsInRegistry,
    // а соседнее статическое поле-ссылка проверяется по видимости актора и отклоняется.
    const secondField = def('f-reg-static', 'registry_row', { registryId: REG_ID });
    registries.rowVisibleFor.mockResolvedValue(false);
    const mixed = await validator.validate(
      [field, secondField],
      { 'f-reg': ROW_OK, 'f-reg-static': ROW_OK },
      undefined,
      ACTOR,
      { trustedFieldIds: new Set(['f-reg']) },
    );
    expect(mixed).toHaveLength(1);
    expect(mixed[0]?.fieldId).toBe('f-reg-static');
    expect(mixed[0]?.reason).toBe('not_found');
  });
});
