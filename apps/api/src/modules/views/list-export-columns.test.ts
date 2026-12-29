import { ErrorCode, Permission } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  assertExportColumns,
  hasRequiredExportPermissions,
  resolveQueuedExportPermissions,
} from './list-export-columns.js';
import { ListExportFileAccessContributor } from './list-export-file-access.provider.js';

/** Проверяет безопасность прав фонового CSV-экспорта и валидацию колонки `awaiting` (#2018). */
describe('list-export-columns (#2018)', () => {
  const prevSup = process.env.ADMIN_SUPERVISION_EMAILS;

  afterEach(() => {
    process.env.ADMIN_SUPERVISION_EMAILS = prevSup;
  });

  it('не сохраняет права серверного надзора в фоновом экспорте, если сняли роль admin или убрали email из .env', async () => {
    process.env.ADMIN_SUPERVISION_EMAILS = 'boss@company.by';
    const queued = [
      Permission.CORE_ADMIN,
      Permission.TASK_VIEW_ALL,
      Permission.PROJECT_VIEW_SECRET,
      Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL,
    ];

    // 1. Роль `admin` снята к моменту исполнения воркера -> секреты НЕ сохраняются.
    const rolesRevoked = {
      effectivePermissions: vi.fn().mockResolvedValue([Permission.TASK_CREATE]),
    };
    const profiles = {
      findEmailById: vi.fn().mockResolvedValue('boss@company.by'),
      hasActiveAdminMode: vi.fn().mockResolvedValue(true),
    };
    const permsRevoked = await resolveQueuedExportPermissions(
      rolesRevoked as never,
      'u1',
      queued,
      profiles,
    );
    expect(permsRevoked).toEqual([Permission.TASK_CREATE]);
    expect(permsRevoked).not.toContain(Permission.PROJECT_VIEW_SECRET);

    // 2. Роль `admin` жива, но email убрали из ADMIN_SUPERVISION_EMAILS -> секреты НЕ сохраняются.
    process.env.ADMIN_SUPERVISION_EMAILS = 'other@company.by';
    const rolesActive = {
      effectivePermissions: vi
        .fn()
        .mockResolvedValue([Permission.CORE_ADMIN, Permission.TASK_VIEW_ALL]),
    };
    const permsNoEnv = await resolveQueuedExportPermissions(
      rolesActive as never,
      'u1',
      queued,
      profiles,
    );
    expect(permsNoEnv).toEqual([Permission.CORE_ADMIN, Permission.TASK_VIEW_ALL]);
    expect(permsNoEnv).not.toContain(Permission.PROJECT_VIEW_SECRET);

    // 3. Роль `admin` жива И email в ADMIN_SUPERVISION_EMAILS -> секреты сохраняются.
    process.env.ADMIN_SUPERVISION_EMAILS = 'boss@company.by';
    const permsOk = await resolveQueuedExportPermissions(
      rolesActive as never,
      'u1',
      queued,
      profiles,
    );
    expect(permsOk).toContain(Permission.PROJECT_VIEW_SECRET);
    expect(permsOk).toContain(Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL);
  });

  it('разрешает колонку awaiting в экспорте задач, но отклоняет сортировку по awaiting (422)', () => {
    expect(() =>
      assertExportColumns({
        entity: 'task',
        columns: [{ field: 'awaiting', label: 'Ожидает решения' }],
        sort: [],
      } as never),
    ).not.toThrow();

    expect(() =>
      assertExportColumns({
        entity: 'task',
        columns: [{ field: 'awaiting', label: 'Ожидает решения' }],
        sort: [{ field: 'awaiting', dir: 'asc' }],
      } as never),
    ).toThrow(expect.objectContaining({ code: ErrorCode.LIST_FIELD_INVALID }));
  });

  it('блокирует скачивание привилегированного CSV после выхода из режима админа и в воркере без активного окна', async () => {
    const adminActor = [Permission.CORE_ADMIN, Permission.PROJECT_VIEW_SECRET];
    expect(hasRequiredExportPermissions(adminActor, [Permission.TASK_CREATE])).toBe(false);
    expect(hasRequiredExportPermissions(adminActor, [Permission.CORE_ADMIN])).toBe(false);
    expect(hasRequiredExportPermissions(adminActor, adminActor)).toBe(true);

    // Воркер: если окно admin_elevated_until уже закрыто, роль admin и секреты не включаются.
    const roles = {
      effectivePermissions: vi.fn().mockResolvedValue([Permission.TASK_CREATE]),
    };
    const profiles = {
      findEmailById: vi.fn().mockResolvedValue('boss@company.by'),
      hasActiveAdminMode: vi.fn().mockResolvedValue(false),
    };
    const perms = await resolveQueuedExportPermissions(roles as never, 'u1', adminActor, profiles);
    expect(roles.effectivePermissions).toHaveBeenCalledWith('u1', undefined, {
      fresh: true,
      excludeAdmin: true,
    });
    expect(perms).toEqual([Permission.TASK_CREATE]);

    // FileAccessContributor запрещает `/files/:id/view` для чужого или после выхода из режима админа.
    const repo = {
      findByFileId: vi.fn().mockResolvedValue({ requestedBy: 'u1', actorJson: adminActor }),
    };
    const contributor = new ListExportFileAccessContributor(repo as never, roles as never);
    await expect(contributor.check('f1', 'u-other')).resolves.toMatchObject({ deny: true });
    await expect(contributor.check('f1', 'u1')).resolves.toMatchObject({ deny: true });
    roles.effectivePermissions.mockResolvedValueOnce(adminActor);
    await expect(contributor.check('f1', 'u1')).resolves.toMatchObject({ canView: true });
  });
});
