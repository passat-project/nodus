import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission } from '@nodus/contracts';

import {
  assertKbUserExists,
  resolveCreateKbSpaceData,
  validateKbAccessSubjects,
} from './kb-space-access.helper.js';

const FORMER_ID = '00000000-0000-4000-8000-000000000099';
const NEW_FORMER_ID = '00000000-0000-4000-8000-000000000098';
const ACTIVE_ID = '00000000-0000-4000-8000-000000000097';

describe('kb-space-access.helper — проверка активности субъектов (#1873)', () => {
  it('пропускает существующего уволенного без повышения прав (read→read, edit→read), но запрещает нового и эскалацию read→edit', async () => {
    const FORMER_EDITOR_ID = '00000000-0000-4000-8000-000000000096';
    const ports = {
      roles: { roleRefs: vi.fn().mockResolvedValue([]) },
      org: { departmentRefs: vi.fn().mockResolvedValue([]) },
      users: {
        findRefs: vi
          .fn()
          .mockImplementation(async (ids: string[]) =>
            ids.map((id) => ({ id, displayName: 'Бывший' })),
          ),
        filterActiveUserIds: vi
          .fn()
          .mockImplementation(async (ids: string[]) => ids.filter((id) => id === ACTIVE_ID)),
      },
    };
    const existingLevels = new Map<string, 'read' | 'edit'>([
      [FORMER_ID, 'read'],
      [FORMER_EDITOR_ID, 'edit'],
    ]);

    // Сохранение без эскалации (read→read, edit→read) + добавление активного — разрешено.
    await expect(
      validateKbAccessSubjects(
        [
          { subjectKind: 'user', subjectId: FORMER_ID, level: 'read' },
          { subjectKind: 'user', subjectId: FORMER_EDITOR_ID, level: 'read' },
          { subjectKind: 'user', subjectId: ACTIVE_ID, level: 'edit' },
        ],
        ports as never,
        existingLevels,
      ),
    ).resolves.toBeUndefined();
    expect(ports.users.filterActiveUserIds).toHaveBeenCalledWith([ACTIVE_ID]);
    expect(ports.users.findRefs).toHaveBeenCalledWith([FORMER_ID, FORMER_EDITOR_ID]);

    // Повышение прав уволенного (read→edit) отклоняется как эскалация.
    await expect(
      validateKbAccessSubjects(
        [{ subjectKind: 'user', subjectId: FORMER_ID, level: 'edit' }],
        ports as never,
        existingLevels,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.KB_ACCESS_SUBJECT_INVALID });

    // Добавление нового уволенного участника отклоняется.
    await expect(
      validateKbAccessSubjects(
        [{ subjectKind: 'user', subjectId: NEW_FORMER_ID, level: 'read' }],
        ports as never,
        existingLevels,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.KB_ACCESS_SUBJECT_INVALID });
  });

  it('assertKbUserExists отклоняет неактивного куратора', async () => {
    const users = { filterActiveUserIds: vi.fn().mockResolvedValue([]) };
    await expect(assertKbUserExists(users as never, FORMER_ID)).rejects.toMatchObject({
      code: ErrorCode.KB_ACCESS_SUBJECT_INVALID,
    });
  });

  it('resolveCreateKbSpaceData защищает создателя без kb.manage_all от самоблокировки при curatorId: null (#1917)', async () => {
    const deps = {
      access: {} as never,
      roles: { roleRefs: vi.fn().mockResolvedValue([]) },
      org: { departmentRefs: vi.fn().mockResolvedValue([]) },
      users: {
        filterActiveUserIds: vi.fn().mockImplementation(async (ids: string[]) => ids),
        findRefs: vi.fn().mockResolvedValue([]),
      },
    };
    const baseInput = {
      kind: 'corporate' as const,
      name: 'Закрытая база',
      description: '',
      icon: 'book-open' as const,
      tone: 1,
      readMode: 'restricted' as const,
      editMode: 'restricted' as const,
      projectEditMode: 'participants' as const,
      curatorId: null,
      accessRules: [],
    };

    // Создатель с kb.space.create (без kb.manage_all) при curatorId: null автоматически становится куратором.
    const creatorOnly = { id: ACTIVE_ID, permissions: [Permission.KB_SPACE_CREATE] };
    const createdByCreator = await resolveCreateKbSpaceData(creatorOnly, baseInput, deps as never);
    expect(createdByCreator.curatorId).toBe(ACTIVE_ID);

    // Администратор с kb.manage_all может осознанно оставить базу без куратора (curatorId: null).
    const adminActor = {
      id: ACTIVE_ID,
      permissions: [Permission.KB_SPACE_CREATE, Permission.KB_MANAGE_ALL],
    };
    const createdByAdmin = await resolveCreateKbSpaceData(adminActor, baseInput, deps as never);
    expect(createdByAdmin.curatorId).toBeNull();
  });
});
