import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { assertKbUserExists, validateKbAccessSubjects } from './kb-space-access.helper.js';

const FORMER_ID = '00000000-0000-4000-8000-000000000099';
const NEW_FORMER_ID = '00000000-0000-4000-8000-000000000098';
const ACTIVE_ID = '00000000-0000-4000-8000-000000000097';

describe('kb-space-access.helper — проверка активности субъектов (#1873)', () => {
  it('пропускает существующего уволенного участника при сохранении, но отклоняет нового уволенного', async () => {
    const ports = {
      roles: { roleRefs: vi.fn().mockResolvedValue([]) },
      org: { departmentRefs: vi.fn().mockResolvedValue([]) },
      users: {
        findRefs: vi.fn().mockResolvedValue([{ id: FORMER_ID, displayName: 'Бывший' }]),
        filterActiveUserIds: vi
          .fn()
          .mockImplementation(async (ids: string[]) => ids.filter((id) => id === ACTIVE_ID)),
      },
    };

    await expect(
      validateKbAccessSubjects(
        [
          { subjectKind: 'user', subjectId: FORMER_ID, level: 'read' },
          { subjectKind: 'user', subjectId: ACTIVE_ID, level: 'edit' },
        ],
        ports as never,
        new Set([FORMER_ID]),
      ),
    ).resolves.toBeUndefined();
    expect(ports.users.filterActiveUserIds).toHaveBeenCalledWith([ACTIVE_ID]);
    expect(ports.users.findRefs).toHaveBeenCalledWith([FORMER_ID]);

    await expect(
      validateKbAccessSubjects(
        [{ subjectKind: 'user', subjectId: NEW_FORMER_ID, level: 'read' }],
        ports as never,
        new Set([FORMER_ID]),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.KB_ACCESS_SUBJECT_INVALID });
  });

  it('assertKbUserExists отклоняет неактивного куратора', async () => {
    const users = { filterActiveUserIds: vi.fn().mockResolvedValue([]) };
    await expect(assertKbUserExists(users as never, FORMER_ID)).rejects.toMatchObject({
      code: ErrorCode.KB_ACCESS_SUBJECT_INVALID,
    });
  });
});
