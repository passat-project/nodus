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
    });

    flags.isEnabled.mockResolvedValueOnce(false);
    expect(await contributor.check(fileId, userId)).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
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
    });
  });
});
