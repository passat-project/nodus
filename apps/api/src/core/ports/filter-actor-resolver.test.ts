import { describe, expect, it, vi } from 'vitest';
import { actorTokenKey, Permission, type AuthUser } from '@nodus/contracts';

import { DomainException } from '../errors/domain-exception.js';
import { FilterActorResolverProvider } from './filter-actor-resolver.provider.js';

const U_ME = '00000000-0000-4000-8000-000000000001';
const U_OLD = '00000000-0000-4000-8000-000000000002';
const U_HEAD = '00000000-0000-4000-8000-000000000003';
const U_SUB = '00000000-0000-4000-8000-000000000004';
const DEPT_ROOT = '00000000-0000-4000-8000-000000000101';
const DEPT_CHILD = '00000000-0000-4000-8000-000000000102';
const ROLE_1 = '00000000-0000-4000-8000-000000000201';

const actorWithDir = { id: U_ME, permissions: [Permission.DIRECTORY_READ] } as unknown as AuthUser;
const actorNoDir = { id: U_ME, permissions: [] } as unknown as AuthUser;

describe('FilterActorResolverProvider (#1319)', () => {
  it('запрещает department/department_head/role без Permission.DIRECTORY_READ (403)', async () => {
    const prisma = { $queryRaw: vi.fn() };
    const provider = new FilterActorResolverProvider(prisma as never);

    await expect(
      provider.resolveTokens(actorNoDir, [
        { kind: 'department', id: DEPT_ROOT, includeSubdepartments: true },
      ]),
    ).rejects.toThrowError(DomainException);

    // Но me и явный user работают без DIRECTORY_READ.
    const res = await provider.resolveTokens(actorNoDir, [
      { kind: 'me' },
      { kind: 'user', id: U_OLD },
    ]);
    expect(res.userIdsByToken.get('me')).toEqual([U_ME]);
    expect(res.userIdsByToken.get(`user:${U_OLD}`)).toEqual([U_OLD]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('разворачивает отдел с/без подотделов, руководителя и роль батчем', async () => {
    const prisma = {
      $queryRaw: vi
        .fn()
        // 1) subtree CTE
        .mockResolvedValueOnce([
          { rootId: DEPT_ROOT, deptId: DEPT_ROOT, depth: 0 },
          { rootId: DEPT_ROOT, deptId: DEPT_CHILD, depth: 1 },
        ])
        // 2) department heads
        .mockResolvedValueOnce([{ deptId: DEPT_ROOT, headId: U_HEAD }])
        // 3) roles
        .mockResolvedValueOnce([{ roleId: ROLE_1, userId: U_SUB }])
        // 4) users of departments
        .mockResolvedValueOnce([
          { id: U_HEAD, deptId: DEPT_ROOT },
          { id: U_SUB, deptId: DEPT_CHILD },
        ]),
    };

    const provider = new FilterActorResolverProvider(prisma as never);
    const tDirect = { kind: 'department' as const, id: DEPT_ROOT, includeSubdepartments: false };
    const tSub = { kind: 'department' as const, id: DEPT_ROOT, includeSubdepartments: true };
    const tHead = { kind: 'department_head' as const, id: DEPT_ROOT };
    const tRole = { kind: 'role' as const, id: ROLE_1 };

    const res = await provider.resolveTokens(actorWithDir, [tDirect, tSub, tHead, tRole]);
    expect(res.userIdsByToken.get(actorTokenKey(tDirect))).toEqual([U_HEAD]);
    expect(res.userIdsByToken.get(actorTokenKey(tSub))).toEqual([U_HEAD, U_SUB]);
    expect(res.deptIdsByToken.get(actorTokenKey(tSub))).toEqual([DEPT_ROOT, DEPT_CHILD]);
    expect(res.userIdsByToken.get(actorTokenKey(tHead))).toEqual([U_HEAD]);
    expect(res.userIdsByToken.get(actorTokenKey(tRole))).toEqual([U_SUB]);
  });
});
