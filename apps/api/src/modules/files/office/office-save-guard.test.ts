import { describe, expect, it, vi } from 'vitest';

import { isFileImmutable, registeredEditorsCheck } from './office-save-guard.js';

/** Unit-тесты усиленной проверки авторов и прав сохранения ONLYOFFICE (SEC-03). */
describe('office-save-guard (SEC-03)', () => {
  it('отклоняет сохранение, если все авторы из body.users деактивированы, несмотря на 7-дневный реестр', async () => {
    const sessions = { editorsOf: vi.fn(async () => ['active-old', 'fired-user']) };
    const profiles = {
      filterActiveUserIds: vi.fn(async (ids: readonly string[]) =>
        ids.filter((id) => id === 'active-old'),
      ),
    };

    const result = await registeredEditorsCheck(sessions as never, profiles as never, 'doc.v1', [
      'fired-user',
    ]);

    expect(result).toEqual({ kind: 'ok', editors: ['fired-user'], allDeactivated: true });
    expect(sessions.editorsOf).not.toHaveBeenCalled();
  });

  it('проверяет всех пользователей из body.users в isFileImmutable, а не только первого', async () => {
    const contributor = {
      check: vi.fn(async (_fileId: string, actorId: string) =>
        actorId === 'kicked-user'
          ? { canView: false, canEdit: false, deny: true }
          : { canView: true, canEdit: true },
      ),
    };
    const fileAccess = { contributors: () => [contributor] };

    expect(await isFileImmutable(fileAccess as never, 'f1', ['ok-user', 'kicked-user'])).toBe(true);
    expect(contributor.check).toHaveBeenCalledWith('f1', 'ok-user');
    expect(contributor.check).toHaveBeenCalledWith('f1', 'kicked-user');
  });
});
