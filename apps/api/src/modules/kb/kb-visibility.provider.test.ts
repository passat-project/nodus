import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission } from '@nodus/contracts';

import {
  allocateUniqueKbSpaceSlug,
  assertKbUserExists,
  deduplicateKbAccessRules,
  validateKbAccessSubjects,
} from './kb-space-access.helper.js';
import { KbVisibilityProvider } from './kb-visibility.provider.js';

/**
 * Юнит-тесты хелперов валидации правил доступа и порта видимости `KbVisibilityProvider` (#1208).
 */
describe('kb-space-access.helper и KbVisibilityProvider', () => {
  const admin = {
    id: '00000000-0000-4000-8000-000000000001',
    permissions: [Permission.KB_SPACE_CREATE, Permission.KB_MANAGE_ALL],
  };
  const regularId = '00000000-0000-4000-8000-000000000002';
  const spaceId = '00000000-0000-4000-8000-00000000b001';
  const roleId = '00000000-0000-4000-8000-00000000d001';

  it('дедупликация, валидация субъектов доступа/куратора и подбор уникального слага', async () => {
    const deduped = deduplicateKbAccessRules([
      { subjectKind: 'role', subjectId: roleId, level: 'read' },
      { subjectKind: 'role', subjectId: roleId, level: 'read' },
      { subjectKind: 'user', subjectId: regularId, level: 'edit' },
    ]);
    expect(deduped).toHaveLength(2);

    const roles = { roleRefs: vi.fn().mockResolvedValue([{ id: roleId, name: 'Роль' }]) };
    const org = { departmentRefs: vi.fn().mockResolvedValue([]) };
    const users = {
      filterActiveUserIds: vi.fn().mockResolvedValue([regularId]),
    };

    await expect(
      validateKbAccessSubjects(deduped, {
        roles: roles as never,
        org: org as never,
        users: users as never,
      }),
    ).resolves.toBeUndefined();

    roles.roleRefs.mockResolvedValueOnce([]);
    await expect(
      validateKbAccessSubjects(deduped, {
        roles: roles as never,
        org: org as never,
        users: users as never,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.KB_ACCESS_SUBJECT_INVALID });

    // Уволенный сотрудник отклоняется в правилах доступа и при назначении куратором (#1873).
    users.filterActiveUserIds.mockResolvedValueOnce([]);
    await expect(
      validateKbAccessSubjects(deduped, {
        roles: roles as never,
        org: org as never,
        users: users as never,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.KB_ACCESS_SUBJECT_INVALID });

    users.filterActiveUserIds.mockResolvedValueOnce([]);
    await expect(assertKbUserExists(users as never, regularId)).rejects.toMatchObject({
      code: ErrorCode.KB_ACCESS_SUBJECT_INVALID,
    });

    const taken = new Set(['test', 'test-2']);
    const slug = await allocateUniqueKbSpaceSlug('corporate', 'test', null, async (c) =>
      taken.has(c),
    );
    expect(slug).toBe('test-3');
  });

  it('KbVisibilityProvider отвечает пусто при выключенном флаге kb и отдаёт метаданные при включённом', async () => {
    const flags = { isEnabled: vi.fn().mockResolvedValue(false) };
    const access = { readableSpaceIds: vi.fn().mockResolvedValue([spaceId]) };
    const accessRepo = {
      findSpaceMetaByIds: vi
        .fn()
        .mockResolvedValue([
          { id: spaceId, name: 'Руководство', kind: 'corporate', projectId: null },
        ]),
    };
    const provider = new KbVisibilityProvider(flags as never, access as never, accessRepo as never);

    expect(await provider.readableSpaceIds(admin as never)).toEqual([]);
    expect((await provider.spaceMeta([spaceId])).size).toBe(0);

    flags.isEnabled.mockResolvedValue(true);
    expect(await provider.readableSpaceIds(admin as never)).toEqual([spaceId]);
    const meta = await provider.spaceMeta([spaceId]);
    expect(meta.get(spaceId)?.name).toBe('Руководство');
  });
});
