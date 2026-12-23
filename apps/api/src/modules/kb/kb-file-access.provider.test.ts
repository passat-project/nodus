import { describe, expect, it, vi } from 'vitest';
import { Permission } from '@nodus/contracts';

import { KbFileAccessContributor } from './kb-file-access.provider.js';

/**
 * Юнит-тесты `KbFileAccessContributor` (#1208):
 * критический инвариант — для файлов вне `kb_page_files` возвращать `null`
 * (чтобы не блокировать файлы чата/писем/задач), для своих — `immutable: true` или `deny: true`.
 */
describe('KbFileAccessContributor', () => {
  const fileId = '00000000-0000-4000-8000-00000000f001';
  const userId = '00000000-0000-4000-8000-00000000u001';

  it('возвращает null для файла, которого нет в kb_page_files (не ломает чат и письма)', async () => {
    const repo = {
      findPageBindingsByFileId: vi.fn().mockResolvedValue([]),
      findPageAncestorsByIds: vi.fn().mockResolvedValue(new Map()),
    };
    const access = { resolveSpacesAccess: vi.fn(), canReadPage: vi.fn() };
    const flags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const roles = { effectivePermissions: vi.fn() };

    const contributor = new KbFileAccessContributor(
      repo as never,
      access as never,
      flags as never,
      roles as never,
    );

    expect(await contributor.check(fileId, userId)).toBeNull();
    expect(roles.effectivePermissions).not.toHaveBeenCalled();
  });

  it('возвращает immutable: true при наличии права чтения хотя бы одной связанной статьи', async () => {
    const space = { id: 's1', kind: 'corporate' };
    const repo = {
      findPageBindingsByFileId: vi
        .fn()
        .mockResolvedValue([{ pageId: 'p1', status: 'published', authorId: 'a1', space }]),
      findPageAncestorsByIds: vi
        .fn()
        .mockResolvedValue(
          new Map([['p1', [{ id: 'root', status: 'published', authorId: 'a1' }]]]),
        ),
    };
    const access = {
      resolveSpacesAccess: vi
        .fn()
        .mockResolvedValue(
          new Map([
            [
              's1',
              { canRead: true, canEdit: false, canManage: false, readOnlyReason: 'no_edit_access' },
            ],
          ]),
        ),
      canReadPage: vi.fn().mockReturnValue(true),
    };
    const flags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const roles = { effectivePermissions: vi.fn().mockResolvedValue([Permission.DIRECTORY_READ]) };

    const contributor = new KbFileAccessContributor(
      repo as never,
      access as never,
      flags as never,
      roles as never,
    );

    expect(await contributor.check(fileId, userId)).toEqual({
      canView: true,
      canEdit: false,
      immutable: true,
    });
    expect(access.resolveSpacesAccess).toHaveBeenCalledWith(
      [space],
      { id: userId, permissions: [Permission.DIRECTORY_READ] },
      { fresh: true },
    );
  });

  it('возвращает deny: true для постороннего или при выключенном фичефлаге kb', async () => {
    const space = { id: 's1', kind: 'project' };
    const repo = {
      findPageBindingsByFileId: vi
        .fn()
        .mockResolvedValue([{ pageId: 'p1', status: 'published', authorId: userId, space }]),
      findPageAncestorsByIds: vi.fn().mockResolvedValue(new Map()),
    };
    const access = {
      resolveSpacesAccess: vi.fn().mockResolvedValue(
        new Map([
          [
            's1',
            {
              canRead: false,
              canEdit: false,
              canManage: false,
              readOnlyReason: 'no_edit_access',
            },
          ],
        ]),
      ),
      canReadPage: vi.fn().mockReturnValue(false),
    };
    const flags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const roles = { effectivePermissions: vi.fn().mockResolvedValue([]) };

    const contributor = new KbFileAccessContributor(
      repo as never,
      access as never,
      flags as never,
      roles as never,
    );

    expect(await contributor.check(fileId, userId)).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
      textDenied: true,
    });

    flags.isEnabled.mockResolvedValueOnce(false);
    expect(await contributor.check(fileId, userId)).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
      textDenied: true,
    });
  });

  it('возвращает deny: true для вложения опубликованной статьи под скрытым черновым предком', async () => {
    const space = { id: 's1', kind: 'corporate' };
    const repo = {
      findPageBindingsByFileId: vi
        .fn()
        .mockResolvedValue([{ pageId: 'p1', status: 'published', authorId: 'a1', space }]),
      findPageAncestorsByIds: vi
        .fn()
        .mockResolvedValue(
          new Map([['p1', [{ id: 'draft-parent', status: 'draft', authorId: 'a1' }]]]),
        ),
    };
    const access = {
      resolveSpacesAccess: vi
        .fn()
        .mockResolvedValue(
          new Map([
            [
              's1',
              { canRead: true, canEdit: false, canManage: false, readOnlyReason: 'no_edit_access' },
            ],
          ]),
        ),
      canReadPage: vi.fn(
        (node: { status: string; authorId: string }) =>
          node.status === 'published' || node.authorId === userId,
      ),
    };
    const flags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const roles = { effectivePermissions: vi.fn().mockResolvedValue([Permission.DIRECTORY_READ]) };

    const contributor = new KbFileAccessContributor(
      repo as never,
      access as never,
      flags as never,
      roles as never,
    );

    expect(await contributor.check(fileId, userId)).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
      textDenied: true,
    });
  });

  it('isTextDenied и textDeniedFileIds fail-closed блокируют секретные проекты, архив и черновики (#1709)', async () => {
    const fOpen = '00000000-0000-4000-8000-00000000f010';
    const fSecret = '00000000-0000-4000-8000-00000000f011';
    const fDraft = '00000000-0000-4000-8000-00000000f012';
    const fArchivedSpace = '00000000-0000-4000-8000-00000000f013';
    const fOther = '00000000-0000-4000-8000-00000000f014';

    const bindingsMap = new Map([
      [
        fOpen,
        [
          {
            pageId: 'p-open',
            status: 'published',
            authorId: 'a1',
            space: { id: 's-open', kind: 'project', projectId: 'proj-open', archivedAt: null },
          },
        ],
      ],
      [
        fSecret,
        [
          {
            pageId: 'p-secret',
            status: 'published',
            authorId: 'a1',
            space: { id: 's-secret', kind: 'project', projectId: 'proj-secret', archivedAt: null },
          },
        ],
      ],
      [
        fDraft,
        [
          {
            pageId: 'p-draft',
            status: 'draft',
            authorId: 'a1',
            space: { id: 's-corp', kind: 'corporate', projectId: null, archivedAt: null },
          },
        ],
      ],
      [
        fArchivedSpace,
        [
          {
            pageId: 'p-arch',
            status: 'published',
            authorId: 'a1',
            space: {
              id: 's-arch',
              kind: 'corporate',
              projectId: null,
              archivedAt: new Date(),
            },
          },
        ],
      ],
    ]);
    const repo = {
      findPageBindingsByFileId: vi.fn(async (id: string) => bindingsMap.get(id) ?? []),
      findPageBindingsByFileIds: vi.fn(async (ids: string[]) => {
        const res = new Map();
        for (const id of ids) {
          const list = bindingsMap.get(id);
          if (list) res.set(id, list);
        }
        return res;
      }),
      findPageAncestorsByIds: vi.fn().mockResolvedValue(new Map()),
    };
    const access = { resolveSpacesAccess: vi.fn(), canReadPage: vi.fn() };
    const flags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const roles = { effectivePermissions: vi.fn() };
    const projects = {
      knowledgeStates: vi.fn().mockResolvedValue(
        new Map([
          ['proj-open', { status: 'active', visibility: 'open', name: 'Open' }],
          ['proj-secret', { status: 'active', visibility: 'secret', name: 'Secret' }],
        ]),
      ),
    };

    const contributor = new KbFileAccessContributor(
      repo as never,
      access as never,
      flags as never,
      roles as never,
      projects as never,
    );

    const denied = await contributor.textDeniedFileIds([
      fOpen,
      fSecret,
      fDraft,
      fArchivedSpace,
      fOther,
    ]);
    expect(denied.has(fOpen)).toBe(false);
    expect(denied.has(fOther)).toBe(false);
    expect(denied.has(fSecret)).toBe(true);
    expect(denied.has(fDraft)).toBe(true);
    expect(denied.has(fArchivedSpace)).toBe(true);
    expect(await contributor.isTextDenied(fSecret)).toBe(true);
    expect(await contributor.isTextDenied(fOpen)).toBe(false);
  });
});
