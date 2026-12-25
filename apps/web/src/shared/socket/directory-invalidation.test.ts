import { describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS } from '@nodus/contracts';

import { absencesKeys } from '../absences/absences-keys.js';
import { positionsKeys } from '../api/positions.js';
import { rolesKeys } from '../api/roles.js';
import { usersListKey } from '../api/users-list.js';
import { workflowKeys } from '../workflow/workflow-api.js';
import { pushDirectoryKeys } from './directory-invalidation.js';
import type { KeyBatcher } from './invalidation-batcher.js';

/** Фиктивный батчер для проверки отправленных ключей и ярусов инвалидации. */
function fakeBatcher() {
  const push = vi.fn();
  return { batcher: { push } as unknown as KeyBatcher, push };
}

describe('pushDirectoryKeys (#1589, W9-14, W9-21)', () => {
  it('события создания и удаления пользователя обновляют список, карточки, дерево, отсутствия и чаты', () => {
    for (const type of [DIRECTORY_EVENTS.USER_CREATED, DIRECTORY_EVENTS.USER_DELETED]) {
      const { batcher, push } = fakeBatcher();
      expect(pushDirectoryKeys(batcher, type)).toBe(true);
      expect(push.mock.calls).toEqual([
        [usersListKey, 'list'],
        [['directory', 'user'], 'list'],
        [['directory', 'departments'], 'list'],
        [absencesKeys.scope(), 'list'],
        [absencesKeys.current(), 'list'],
        [workflowKeys.resolveCreationAll(), 'list'],
        [['calendar', 'birthdays'], 'list'],
        [['chat', 'conversations'], 'list'],
        [['chat', 'members'], 'list'],
        [['chat', 'conversations', 'direct'], 'list'],
        [['chat', 'conversations', 'item'], 'list'],
        [['chat', 'conversations', 'lookup'], 'list'],
      ]);
    }
  });

  it('обновление, активация и деактивация пользователя инвалидируют роли и нужные ключи чатов', () => {
    const upd = fakeBatcher();
    expect(pushDirectoryKeys(upd.batcher, DIRECTORY_EVENTS.USER_UPDATED)).toBe(true);
    expect(upd.push.mock.calls).toEqual([
      [usersListKey, 'list'],
      [['directory', 'user'], 'list'],
      [['directory', 'departments'], 'list'],
      [absencesKeys.scope(), 'list'],
      [absencesKeys.current(), 'list'],
      [workflowKeys.resolveCreationAll(), 'list'],
      [['calendar', 'birthdays'], 'list'],
      [['chat', 'members'], 'list'],
      [['chat', 'conversations', 'direct'], 'list'],
      [rolesKeys.all, 'list'],
    ]);

    for (const type of [DIRECTORY_EVENTS.USER_ACTIVATED, DIRECTORY_EVENTS.USER_DEACTIVATED]) {
      const { batcher, push } = fakeBatcher();
      expect(pushDirectoryKeys(batcher, type)).toBe(true);
      expect(push.mock.calls).toEqual([
        [usersListKey, 'list'],
        [['directory', 'user'], 'list'],
        [['directory', 'departments'], 'list'],
        [absencesKeys.scope(), 'list'],
        [absencesKeys.current(), 'list'],
        [absencesKeys.windows(), 'list'],
        [workflowKeys.resolveCreationAll(), 'list'],
        [['calendar', 'birthdays'], 'list'],
        [['chat', 'conversations'], 'list'],
        [['chat', 'members'], 'list'],
        [['chat', 'conversations', 'direct'], 'list'],
        [['chat', 'conversations', 'item'], 'list'],
        [['chat', 'conversations', 'lookup'], 'list'],
        [rolesKeys.all, 'list'],
      ]);
    }
  });

  it('создание приглашения обновляет список, карточки и дерево подразделений без ролей и отсутствий', () => {
    const { batcher, push } = fakeBatcher();
    expect(pushDirectoryKeys(batcher, DIRECTORY_EVENTS.INVITATION_CREATED)).toBe(true);
    expect(push.mock.calls).toEqual([
      [usersListKey, 'list'],
      [['directory', 'user'], 'list'],
      [['directory', 'departments'], 'list'],
    ]);
  });

  it('события подразделений обновляют список, карточки, дерево и область отсутствий; удаление — ещё и роли', () => {
    for (const type of [
      DIRECTORY_EVENTS.DEPARTMENT_CREATED,
      DIRECTORY_EVENTS.DEPARTMENT_UPDATED,
      DIRECTORY_EVENTS.DEPARTMENT_REORDERED,
    ]) {
      const { batcher, push } = fakeBatcher();
      expect(pushDirectoryKeys(batcher, type)).toBe(true);
      expect(push.mock.calls).toEqual([
        [usersListKey, 'list'],
        [['directory', 'user'], 'list'],
        [['directory', 'departments'], 'list'],
        [absencesKeys.scope(), 'list'],
        [absencesKeys.current(), 'list'],
        [workflowKeys.resolveCreationAll(), 'list'],
      ]);
    }

    const del = fakeBatcher();
    expect(pushDirectoryKeys(del.batcher, DIRECTORY_EVENTS.DEPARTMENT_DELETED)).toBe(true);
    expect(del.push.mock.calls).toEqual([
      [usersListKey, 'list'],
      [['directory', 'user'], 'list'],
      [['directory', 'departments'], 'list'],
      [absencesKeys.scope(), 'list'],
      [absencesKeys.current(), 'list'],
      [workflowKeys.resolveCreationAll(), 'list'],
      [rolesKeys.all, 'list'],
    ]);
  });

  it('события должностей обновляют список, карточки и справочник должностей', () => {
    for (const type of [
      DIRECTORY_EVENTS.POSITION_CREATED,
      DIRECTORY_EVENTS.POSITION_UPDATED,
      DIRECTORY_EVENTS.POSITION_DELETED,
    ]) {
      const { batcher, push } = fakeBatcher();
      expect(pushDirectoryKeys(batcher, type)).toBe(true);
      expect(push.mock.calls).toEqual([
        [usersListKey, 'list'],
        [['directory', 'user'], 'list'],
        [positionsKeys.all, 'list'],
        [workflowKeys.resolveCreationAll(), 'list'],
      ]);
    }
  });

  it('события ролей обновляют только кэш ролей и карточки сотрудников, без списка и дерева', () => {
    for (const type of [
      DIRECTORY_EVENTS.ROLE_CREATED,
      DIRECTORY_EVENTS.ROLE_UPDATED,
      DIRECTORY_EVENTS.ROLE_DELETED,
      DIRECTORY_EVENTS.ROLE_PERMISSIONS_CHANGED,
      DIRECTORY_EVENTS.ROLE_MEMBERS_CHANGED,
    ]) {
      const { batcher, push } = fakeBatcher();
      expect(pushDirectoryKeys(batcher, type)).toBe(true);
      expect(push.mock.calls).toEqual([
        [rolesKeys.all, 'list'],
        [['directory', 'user'], 'list'],
        [workflowKeys.resolveCreationAll(), 'list'],
      ]);
    }
  });

  it('игнорирует события других доменов и личные auth-события', () => {
    const { batcher, push } = fakeBatcher();
    expect(pushDirectoryKeys(batcher, DIRECTORY_EVENTS.USER_SESSIONS_REVOKED)).toBe(false);
    expect(pushDirectoryKeys(batcher, DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED)).toBe(false);
    expect(pushDirectoryKeys(batcher, 'chat.message_sent')).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });
});
