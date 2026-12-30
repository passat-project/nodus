import { describe, expect, it, vi } from 'vitest';

import { AiPrivacyContext } from '../../core/privacy/ai-privacy-context.js';
import { KbAccessService } from './kb-access.service.js';

/** Тест изоляции секретных проектных баз и черновиков БЗ в облачном контуре ИИ. */
describe('KbAccessService (AiPrivacyContext)', () => {
  it('скрывает секретные проектные базы и черновики в облачном режиме', async () => {
    const projects = {
      viewScopeFor: vi.fn(async () => ({
        visibleProjectIds: ['proj-1'],
        hiddenProjectIds: [],
      })),
      freshViewScopeFor: vi.fn(async () => ({
        visibleProjectIds: ['proj-1'],
        hiddenProjectIds: [],
      })),
      knowledgeStates: vi.fn(
        async () =>
          new Map([['proj-1', { visibility: 'secret' as const, status: 'active' as const }]]),
      ),
      rolesIn: vi.fn(async () => ({ 'proj-1': ['member'] })),
    };
    const service = new KbAccessService(
      { findRulesForSpaces: vi.fn(async () => []) } as never,
      { effectiveRoleIds: vi.fn(async () => []) } as never,
      { departmentAncestorIds: vi.fn(async () => []) } as never,
      projects as never,
    );
    const space = {
      id: 'sp-1',
      kind: 'project' as const,
      projectId: 'proj-1',
      accessMode: 'company' as const,
      isSystem: false,
      archivedAt: null,
    };
    const actor = { id: 'u1', permissions: ['kb.read'] };

    const normal = await service.resolveSpaceAccess(space as never, actor);
    expect(normal.canRead).toBe(true);

    const cloud = await AiPrivacyContext.run(true, () =>
      service.resolveSpaceAccess(space as never, actor),
    );
    expect(cloud.canRead).toBe(false);

    const draftAllowed = AiPrivacyContext.run(true, () =>
      service.canReadPage(
        { status: 'draft', authorId: 'u1' } as never,
        {
          canRead: true,
          canEdit: true,
          canManage: false,
          readOnlyReason: null,
        },
        actor.id,
      ),
    );
    expect(draftAllowed).toBe(false);

    // Архивная корпоративная база скрывается для облачного ИИ даже при правах куратора / kb.manage_all.
    const archivedCorporate = {
      id: 'sp-corp-arch',
      kind: 'corporate' as const,
      projectId: null,
      curatorId: 'u1',
      readMode: 'all' as const,
      editMode: 'all' as const,
      isSystem: false,
      archivedAt: new Date('2026-01-01T00:00:00Z'),
    };
    const corpNormal = await service.resolveSpaceAccess(archivedCorporate as never, {
      id: 'u1',
      permissions: ['kb.read', 'kb.manage_all'],
    });
    expect(corpNormal.canRead).toBe(true);
    const corpCloud = await AiPrivacyContext.run(true, () =>
      service.resolveSpaceAccess(archivedCorporate as never, {
        id: 'u1',
        permissions: ['kb.read', 'kb.manage_all'],
      }),
    );
    expect(corpCloud.canRead).toBe(false);

    // Корпоративная БЗ с ограниченным чтением (`readMode = 'restricted'`) скрыта для облачного ИИ даже у админа (#2038).
    const restrictedCorporate = {
      id: 'sp-corp-restricted',
      kind: 'corporate' as const,
      projectId: null,
      curatorId: 'u1',
      readMode: 'restricted' as const,
      editMode: 'restricted' as const,
      isSystem: false,
      archivedAt: null,
      accessRules: [{ level: 'read', subjectKind: 'user', subjectId: 'u1' }],
    };
    const restrictedNormal = await service.resolveSpaceAccess(restrictedCorporate as never, {
      id: 'u1',
      permissions: ['kb.read', 'kb.manage_all'],
    });
    expect(restrictedNormal.canRead).toBe(true);
    const restrictedCloud = await AiPrivacyContext.run(true, () =>
      service.resolveSpaceAccess(restrictedCorporate as never, {
        id: 'u1',
        permissions: ['kb.read', 'kb.manage_all'],
      }),
    );
    expect(restrictedCloud.canRead).toBe(false);

    // Открытая корпоративная БЗ (`readMode = 'all'`) остаётся доступной облачному ИИ.
    const openCorporate = {
      ...restrictedCorporate,
      id: 'sp-corp-open',
      readMode: 'all' as const,
      accessRules: [],
    };
    const openCloud = await AiPrivacyContext.run(true, () =>
      service.resolveSpaceAccess(openCorporate as never, actor),
    );
    expect(openCloud.canRead).toBe(true);
  });
});
