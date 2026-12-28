import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  LIST_SYSTEM_FIELDS_BY_ENTITY,
  type AuthUser,
  type FilterGroup,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import type { ListCfDef } from '../../../core/lists/list-ext-sql.js';
import { EMPTY_RESOLVED_ACTORS } from '../../../core/ports/filter-actor-resolver.port.js';
import { CounterpartiesQueryService } from './counterparties-query.service.js';
import { buildCounterpartyPageSql, counterpartyFilterSqlSpec } from './counterparty-filter-sql.js';

const CF_RATING = '00000000-0000-4000-8000-000000000101';
const CF_DELETED = '00000000-0000-4000-8000-000000000199';
const VIEW_1 = '00000000-0000-4000-8000-000000000201';
const CP_1 = '00000000-0000-4000-8000-000000000301';

const defs = new Map<string, ListCfDef>([
  [CF_RATING, { id: CF_RATING, type: 'text', settings: {} } as ListCfDef],
]);

describe('counterpartyFilterSqlSpec (#1319)', () => {
  it('покрывает все системные поля LIST_SYSTEM_FIELDS_BY_ENTITY.counterparty', () => {
    const spec = counterpartyFilterSqlSpec(defs);
    for (const field of LIST_SYSTEM_FIELDS_BY_ENTITY.counterparty) {
      expect(spec.fields[field]).toBeDefined();
    }
  });

  it('строит параметризованный SQL для shortName, fullName, unp, address, createdAt и cf.*', () => {
    const spec = counterpartyFilterSqlSpec(defs);
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'shortName', op: 'contains', value: 'Пассат' },
        { kind: 'rule', field: 'fullName', op: 'contains', value: 'Общество' },
        { kind: 'rule', field: 'unp', op: 'eq', value: '100123456' },
        { kind: 'rule', field: 'address', op: 'not_empty' },
        { kind: 'rule', field: 'createdAt', op: 'gte', value: '2026-01-01' },
        { kind: 'rule', field: `cf.${CF_RATING}`, op: 'eq', value: 'A' },
      ],
    };
    const sql = filterTreeSql(tree, spec);
    expect(sql.sql).toContain('c.short_name ILIKE');
    expect(sql.sql).toContain('c.full_name ILIKE');
    expect(sql.sql).toContain('c.unp =');
    expect(sql.sql).toContain('c.address IS NOT NULL');
    expect(sql.sql).toContain('c.created_at >=');
    expect(sql.sql).toContain('c.custom_fields @>');
  });

  it('переводит archived в проверку c.archived_at IS [NOT] NULL и отклоняет невалидный тип/оператор (422)', () => {
    const spec = counterpartyFilterSqlSpec(defs);
    const archivedTrue = filterTreeSql(
      {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'archived', op: 'eq', value: true }],
      },
      spec,
    );
    expect(archivedTrue.sql).toContain('c.archived_at IS NOT NULL');

    const archivedFalse = filterTreeSql(
      {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'archived', op: 'eq', value: false }],
      },
      spec,
    );
    expect(archivedFalse.sql).toContain('c.archived_at IS NULL');

    const archivedNeTrue = filterTreeSql(
      {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'archived', op: 'ne', value: true }],
      },
      spec,
    );
    expect(archivedNeTrue.sql).toContain('c.archived_at IS NULL');

    expect(() =>
      filterTreeSql(
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'archived', op: 'eq', value: 'yes' }],
        },
        spec,
      ),
    ).toThrowError(DomainException);
  });

  it('толерантен к удалённому cf.* из viewId, но отклоняет неизвестные поля и cf.* из filterTree (422)', () => {
    const spec = counterpartyFilterSqlSpec(defs);
    const deletedCf: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: `cf.${CF_DELETED}`, op: 'eq', value: 'x' }],
    };
    expect(
      filterTreeSql(deletedCf, spec, EMPTY_RESOLVED_ACTORS, new Date(), {
        tolerateUnknownCustomFields: true,
      }).sql,
    ).toBe('(true)');
    expect(() =>
      filterTreeSql(deletedCf, spec, EMPTY_RESOLVED_ACTORS, new Date(), {
        tolerateUnknownCustomFields: false,
      }),
    ).toThrowError(DomainException);
  });

  it('buildCounterpartyPageSql сохраняет keyset-курсор (short_name, id) и поиск по УНП/названию', () => {
    const extraFilter = filterTreeSql(
      {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'unp', op: 'eq', value: '100' }],
      },
      counterpartyFilterSqlSpec(defs),
    );
    const sql = buildCounterpartyPageSql(
      { search: '100', includeArchived: false, extraFilter },
      { shortName: 'АО «А»', id: CP_1 },
      25,
    );
    expect(sql.sql).toContain('c.archived_at IS NULL');
    expect(sql.sql).toContain("replace(lower(COALESCE(c.unp, '')), 'ё', 'е') LIKE");
    expect(sql.sql).toContain('(c.short_name, c.id) >');
    expect(sql.sql).toContain('ORDER BY c.short_name ASC, c.id ASC');
  });

  it('CounterpartiesQueryService.list резолвит viewId и filterTree и передаёт extraFilter в findPage', async () => {
    const findPage = vi.fn(async () => []);
    const counterparties = {
      findPage,
      countsByIds: vi.fn(async () => new Map()),
      letterUsages: vi.fn(async () => []),
    };
    const contacts = { countActiveByCounterparties: vi.fn(async () => new Map()) };
    const letters = { visibleLetterIds: vi.fn(async () => new Set<string>()) };
    const customFields = { definitions: vi.fn(async () => []) };
    const savedViews = {
      canView: vi.fn(),
      resolveFilterTree: vi.fn(async (): Promise<FilterGroup> => ({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'archived', op: 'eq', value: false }],
      })),
    };
    const actorResolver = { resolveTokens: vi.fn() };
    const svc = new CounterpartiesQueryService(
      counterparties as never,
      contacts as never,
      letters as never,
      undefined,
      customFields as never,
      savedViews as never,
      actorResolver as never,
    );
    const actor = {
      id: '00000000-0000-4000-8000-000000000001',
      permissions: [],
    } as unknown as AuthUser;

    await svc.list(
      {
        limit: 50,
        includeArchived: true,
        viewId: VIEW_1,
        filterTree: {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'shortName', op: 'contains', value: 'Пассат' }],
        },
      },
      actor,
    );

    expect(savedViews.resolveFilterTree).toHaveBeenCalledWith(VIEW_1, 'counterparty', actor);
    expect(findPage).toHaveBeenCalledWith(
      expect.objectContaining({
        extraFilter: expect.objectContaining({
          sql: expect.stringContaining('c.short_name ILIKE'),
        }),
      }),
      null,
      50,
    );
  });

  it('отклоняет неизвестное поле ошибкой 422 LIST_FIELD_INVALID', async () => {
    const spec = counterpartyFilterSqlSpec(defs);
    try {
      filterTreeSql(
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'nonExistent', op: 'eq', value: '1' }],
        },
        spec,
      );
      expect.unreachable('expected 422');
    } catch (err) {
      expect(err).toBeInstanceOf(DomainException);
      expect((err as DomainException).code).toBe(ErrorCode.LIST_FIELD_INVALID);
    }
  });
});
