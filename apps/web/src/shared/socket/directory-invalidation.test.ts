import { describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS } from '@nodus/contracts';

import { positionsKeys } from '../api/positions.js';
import { usersListKey } from '../api/users-list.js';
import { pushDirectoryKeys } from './directory-invalidation.js';
import type { KeyBatcher } from './invalidation-batcher.js';

function fakeBatcher() {
  const push = vi.fn();
  return { batcher: { push } as unknown as KeyBatcher, push };
}

describe('pushDirectoryKeys (#1589)', () => {
  it('обновляет список сотрудников при создании, активации и деактивации пользователя', () => {
    for (const type of [
      DIRECTORY_EVENTS.USER_CREATED,
      DIRECTORY_EVENTS.USER_UPDATED,
      DIRECTORY_EVENTS.USER_ACTIVATED,
      DIRECTORY_EVENTS.USER_DEACTIVATED,
      DIRECTORY_EVENTS.USER_DELETED,
    ]) {
      const { batcher, push } = fakeBatcher();
      expect(pushDirectoryKeys(batcher, type)).toBe(true);
      expect(push).toHaveBeenCalledTimes(1);
      expect(push).toHaveBeenCalledWith(usersListKey, 'list');
    }
  });

  it('при изменении подразделения или должности инвалидирует и справочник, и список сотрудников', () => {
    const dep = fakeBatcher();
    expect(pushDirectoryKeys(dep.batcher, DIRECTORY_EVENTS.DEPARTMENT_UPDATED)).toBe(true);
    expect(dep.push).toHaveBeenCalledWith(usersListKey, 'list');
    expect(dep.push).toHaveBeenCalledWith(['directory', 'departments'], 'list');

    const pos = fakeBatcher();
    expect(pushDirectoryKeys(pos.batcher, DIRECTORY_EVENTS.POSITION_UPDATED)).toBe(true);
    expect(pos.push).toHaveBeenCalledWith(usersListKey, 'list');
    expect(pos.push).toHaveBeenCalledWith(positionsKeys.all, 'list');
  });

  it('игнорирует события других доменов и личные auth-события', () => {
    const { batcher, push } = fakeBatcher();
    expect(pushDirectoryKeys(batcher, DIRECTORY_EVENTS.USER_SESSIONS_REVOKED)).toBe(false);
    expect(pushDirectoryKeys(batcher, 'chat.message_sent')).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });
});
