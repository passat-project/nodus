import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  LIST_SYSTEM_FIELDS_BY_ENTITY,
  type AuthUser,
  type FilterGroup,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import { filterTreeSql } from '../../core/lists/filter-tree-sql.js';
import type { ListCfDef } from '../../core/lists/list-ext-sql.js';
import type { ResolvedActorResult } from '../../core/ports/filter-actor-resolver.port.js';
import { userFilterSqlSpec } from './user-filter-sql.js';
import { listUsersOf, type OrganizationDeps } from './users-organization.js';

const U_ME = '00000000-0000-4000-8000-000000000001';
const U_MGR = '00000000-0000-4000-8000-000000000002';
const DEPT_ROOT = '00000000-0000-4000-8000-000000000101';
const DEPT_SUB = '00000000-0000-4000-8000-000000000102';
const DEPT_DIRECT = '00000000-0000-4000-8000-000000000103';
const POS_1 = '00000000-0000-4000-8000-000000000201';
const CF_CITY = '00000000-0000-4000-8000-000000000301';
const CF_DELETED = '00000000-0000-4000-8000-000000000399';
const VIEW_1 = '00000000-0000-4000-8000-000000000401';

const defs = new Map<string, ListCfDef>([
  [CF_CITY, { id: CF_CITY, type: 'text', settings: {} } as ListCfDef],
]);

const resolved: ResolvedActorResult = {
  userIdsByToken: new Map([['me', [U_ME]]]),
  deptIdsByToken: new Map([[`dept:${DEPT_ROOT}:1`, [DEPT_ROOT, DEPT_SUB]]]),
};

describe('userFilterSqlSpec (#1319)', () => {
  it('покрывает все системные поля LIST_SYSTEM_FIELDS_BY_ENTITY.employee', () => {
    const spec = userFilterSqlSpec(defs);
    for (const field of LIST_SYSTEM_FIELDS_BY_ENTITY.employee) {
      expect(spec.fields[field]).toBeDefined();
    }
  });

  it('поддерживает department как прямой UUID и как ActorToken через deptIdsByToken', () => {
    const spec = userFilterSqlSpec(defs);
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'department', op: 'eq', value: DEPT_DIRECT },
        {
          kind: 'rule',
          field: 'department',
          op: 'in',
          value: [{ kind: 'department', id: DEPT_ROOT, includeSubdepartments: true }],
        },
      ],
    };
    const sql = filterTreeSql(tree, spec, resolved);
    expect(sql.sql).toContain('u.department_id = ANY(');
    expect(sql.values).toContainEqual([DEPT_DIRECT]);
    expect(sql.values).toContainEqual([DEPT_ROOT, DEPT_SUB]);
  });

  it('строит параметризованный SQL для manager (actor), position, fullName, email, status, createdAt и cf.*', () => {
    const spec = userFilterSqlSpec(defs);
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'fullName', op: 'contains', value: 'Иванов' },
        { kind: 'rule', field: 'email', op: 'eq', value: 'ivanov@test.by' },
        { kind: 'rule', field: 'position', op: 'eq', value: POS_1 },
        { kind: 'rule', field: 'manager', op: 'eq', value: { kind: 'me' } },
        { kind: 'rule', field: 'status', op: 'in', value: ['active', 'invited'] },
        { kind: 'rule', field: 'createdAt', op: 'gte', value: '2026-01-01' },
        { kind: 'rule', field: `cf.${CF_CITY}`, op: 'eq', value: 'Минск' },
      ],
    };
    const sql = filterTreeSql(tree, spec, resolved);
    expect(sql.sql).toContain('u.display_name ILIKE');
    expect(sql.sql).toContain('u.email =');
    expect(sql.sql).toContain('u.position_id =');
    expect(sql.sql).toContain('u.manager_id = ANY(');
    expect(sql.sql).toContain('u.status::text = ANY(');
    expect(sql.sql).toContain('u.created_at >=');
    expect(sql.sql).toContain('u.custom_fields @>');
    expect(sql.values).toContainEqual([U_ME]);
    expect(sql.values).toContainEqual(['active', 'invited']);
  });

  it('отклоняет неизвестное поле и удалённый cf.* при tolerateUnknownCustomFields=false (422)', () => {
    const spec = userFilterSqlSpec(defs);
    const badField: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'secretNote', op: 'eq', value: 'x' }],
    };
    expect(() => filterTreeSql(badField, spec)).toThrowError(DomainException);

    const deletedCf: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: `cf.${CF_DELETED}`, op: 'eq', value: 'x' }],
    };
    try {
      filterTreeSql(deletedCf, spec, resolved, new Date(), { tolerateUnknownCustomFields: false });
      expect.unreachable('expected 422');
    } catch (err) {
      expect(err).toBeInstanceOf(DomainException);
      expect((err as DomainException).code).toBe(ErrorCode.LIST_FIELD_INVALID);
    }
    const fromView = filterTreeSql(deletedCf, spec, resolved, new Date(), {
      tolerateUnknownCustomFields: true,
    });
    expect(fromView.sql).toBe('(true)');
  });

  it('listUsersOf резолвит viewId и ActorToken и передаёт extraFilter в UsersRepository.findPage', async () => {
    const actor = { id: U_ME, permissions: ['directory.read'] } as unknown as AuthUser;
    const findPage = vi.fn(async () => ({ items: [], nextCursor: null }));
    const savedViews = {
      canView: vi.fn(),
      resolveFilterTree: vi.fn(async (): Promise<FilterGroup> => ({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'status', op: 'eq', value: 'active' }],
      })),
    };
    const actorResolver = {
      resolveTokens: vi.fn(async () => ({
        userIdsByToken: new Map([['me', [U_MGR]]]),
        deptIdsByToken: new Map([[`dept:${DEPT_ROOT}:1`, [DEPT_ROOT, DEPT_SUB]]]),
      })),
    };
    const deps: OrganizationDeps = {
      users: { findPage } as never,
      org: {} as never,
      departments: {} as never,
      avatarUrlOf: () => null,
      registry: { definitions: vi.fn(async () => []) } as never,
      savedViews,
      actorResolver,
    };

    await listUsersOf(
      {
        limit: 20,
        viewId: VIEW_1,
        filterTree: {
          kind: 'group',
          logic: 'and',
          items: [
            {
              kind: 'rule',
              field: 'department',
              op: 'in',
              value: [{ kind: 'department', id: DEPT_ROOT, includeSubdepartments: true }],
            },
            { kind: 'rule', field: 'manager', op: 'eq', value: { kind: 'me' } },
          ],
        },
      },
      deps,
      actor,
    );

    expect(savedViews.resolveFilterTree).toHaveBeenCalledWith(VIEW_1, 'employee', actor);
    expect(actorResolver.resolveTokens).toHaveBeenCalledTimes(1);
    expect(findPage).toHaveBeenCalledWith(
      expect.objectContaining({
        extraFilter: expect.objectContaining({
          sql: expect.stringContaining('u.department_id = ANY('),
        }),
      }),
      undefined,
      20,
    );
  });
});
