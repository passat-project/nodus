import { describe, expect, it, vi } from 'vitest';

import { isFileEditDenied, registeredEditorsCheck } from './office-save-guard.js';

/** Unit-тесты усиленной проверки авторов и прав сохранения ONLYOFFICE (SEC-03, #1709). */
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

    expect(result).toEqual({
      kind: 'ok',
      editors: ['fired-user'],
      activeEditors: [],
      allDeactivated: true,
    });
    expect(sessions.editorsOf).not.toHaveBeenCalled();
  });

  it('возвращает активных body.users сразу без обращения к Redis-реестру (#1709)', async () => {
    const sessions = { editorsOf: vi.fn(async () => []) };
    const profiles = {
      filterActiveUserIds: vi.fn(async (ids: readonly string[]) => [...ids]),
    };

    const result = await registeredEditorsCheck(sessions as never, profiles as never, 'doc.v1', [
      'active-user',
    ]);

    expect(result).toEqual({
      kind: 'ok',
      editors: ['active-user'],
      activeEditors: ['active-user'],
      allDeactivated: false,
    });
    expect(sessions.editorsOf).not.toHaveBeenCalled();
  });

  it('проверяет позитивное право canEdit у всех пользователей в isFileEditDenied (#1709)', async () => {
    const contributor = {
      check: vi.fn(async (_fileId: string, actorId: string) =>
        actorId === 'kicked-user'
          ? { canView: false, canEdit: false, deny: true }
          : { canView: true, canEdit: true },
      ),
    };
    const fileAccess = { contributors: () => [contributor] };

    expect(
      await isFileEditDenied(fileAccess as never, { id: 'f1', ownerId: 'owner-1' }, [
        'ok-user',
        'kicked-user',
      ]),
    ).toBe(true);
    expect(contributor.check).toHaveBeenCalledWith('f1', 'ok-user');
    expect(contributor.check).toHaveBeenCalledWith('f1', 'kicked-user');
  });

  it('отклоняет сохранение, если пользователь имеет только canView без canEdit (например, вложение БЗ)', async () => {
    const contributor = {
      check: vi.fn(async () => ({ canView: true, canEdit: false })),
    };
    const fileAccess = { contributors: () => [contributor] };

    expect(
      await isFileEditDenied(fileAccess as never, { id: 'f1', ownerId: 'owner-1' }, ['reader-1']),
    ).toBe(true);
  });
});
