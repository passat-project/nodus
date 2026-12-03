import { describe, expect, it, vi } from 'vitest';

import { KbAccessService } from './kb-access.service.js';
import {
  buildBaseSpaceSlug,
  buildBreadcrumbsForNode,
  buildKbSearchSnippet,
  computeKbContentSha,
  filterVisibleKbTree,
  formatPathLabel,
  withSlugSuffix,
} from './kb-content.utils.js';

/**
 * Юнит-тесты утилит контента/дерева БЗ и ассертов `KbAccessService` (#1208).
 */
describe('kb-content.utils и ассерты KbAccessService', () => {
  const actor = { id: '00000000-0000-4000-8000-000000000010', permissions: [] };

  it('SHA-256, слаги, хлебные крошки, сниппет и фильтрация осиротевших веток дерева', () => {
    expect(computeKbContentSha('A', 'B')).toHaveLength(64);
    expect(buildBaseSpaceSlug('project', 'X', 'ABCDEF12-0000')).toBe('project-abcdef12');
    expect(buildBaseSpaceSlug('corporate', '!!!')).toBe('section');
    expect(withSlugSuffix('guide', 1)).toBe('guide');
    expect(withSlugSuffix('guide', 3)).toBe('guide-3');

    const byId = new Map([
      ['root', { id: 'root', parentId: null, kind: 'folder', title: 'Корень' }],
      ['sub', { id: 'sub', parentId: 'root', kind: 'folder', title: 'Подраздел' }],
      ['leaf', { id: 'leaf', parentId: 'sub', kind: 'page', title: 'Статья' }],
    ]);
    const crumbs = buildBreadcrumbsForNode('leaf', byId);
    expect(formatPathLabel(crumbs)).toBe('Корень / Подраздел');
    expect(
      buildKbSearchSnippet('## Глава\nОчень важный текст про регламент работы.', 'регламент', 40),
    ).toContain('регламент');
    expect(buildKbSearchSnippet('', 'тест')).toBe('');

    const visible = filterVisibleKbTree(
      [
        { id: '1', parentId: null, ok: false },
        { id: '2', parentId: '1', ok: true },
        { id: '3', parentId: null, ok: true },
      ],
      (item) => item.ok,
    );
    expect(visible.map((i) => i.id)).toEqual(['3']);
  });

  it('KbAccessService: readableSpaceIds, resolveProjectKbRights и все ассерты отказов', async () => {
    const accessRepo = { findActiveSpacesForAccess: vi.fn().mockResolvedValue([]) };
    const roles = { effectiveRoleIds: vi.fn().mockResolvedValue([]) };
    const org = { departmentAncestorIds: vi.fn().mockResolvedValue([]) };
    const projects = {
      freshViewScopeFor: vi.fn().mockResolvedValue({ visibleProjectIds: ['p1'] }),
      viewScopeFor: vi.fn().mockResolvedValue({ visibleProjectIds: ['p1'] }),
      knowledgeStates: vi
        .fn()
        .mockResolvedValue(
          new Map([['p1', { id: 'p1', name: 'П1', visibility: 'open', status: 'active' }]]),
        ),
      rolesIn: vi.fn().mockResolvedValue({ p1: ['manager'] }),
    };
    const svc = new KbAccessService(
      accessRepo as never,
      roles as never,
      org as never,
      projects as never,
    );

    expect(await svc.readableSpaceIds(actor)).toEqual([]);
    const rights = await svc.resolveProjectKbRights('p1', actor, { fresh: true });
    expect(rights.canManage).toBe(true);

    expect(() =>
      svc.assertSpaceReadable({
        canRead: false,
        canEdit: false,
        canManage: false,
        readOnlyReason: 'no_edit_access',
      }),
    ).toThrow();
    expect(() =>
      svc.assertSpaceWritable({
        canRead: true,
        canEdit: false,
        canManage: false,
        readOnlyReason: 'space_archived',
      }),
    ).toThrow();
    expect(() =>
      svc.assertSpaceWritable({
        canRead: true,
        canEdit: false,
        canManage: false,
        readOnlyReason: 'project_archived',
      }),
    ).toThrow();
    expect(() =>
      svc.assertSpaceWritable({
        canRead: true,
        canEdit: false,
        canManage: false,
        readOnlyReason: 'no_edit_access',
      }),
    ).toThrow();
    expect(() =>
      svc.assertSpaceManageable({
        canRead: true,
        canEdit: true,
        canManage: true,
        readOnlyReason: 'space_archived',
      }),
    ).toThrow();
    expect(() =>
      svc.assertSpaceManageable({
        canRead: true,
        canEdit: true,
        canManage: false,
        readOnlyReason: 'no_edit_access',
      }),
    ).toThrow();
  });
});
