import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { assertRolesExist } from './users-profile.js';

/** #1152: дубль id в roleIds — не «неизвестная роль», а тот же набор. */
describe('assertRolesExist: дубли roleIds', () => {
  it('сравнивает уникальный набор и не падает на повторе', async () => {
    const roles = { countByIds: vi.fn(async () => 1) };

    await expect(assertRolesExist(roles as never, ['r-1', 'r-1'])).resolves.toBeUndefined();
    expect(roles.countByIds).toHaveBeenCalledWith(['r-1']);
  });

  it('неизвестная роль всё равно отклоняется', async () => {
    const roles = { countByIds: vi.fn(async () => 1) };

    await expect(assertRolesExist(roles as never, ['r-1', 'r-2'])).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      details: { roleIds: ['r-1', 'r-2'] },
    });
  });

  it('пустой список — без запроса', async () => {
    const roles = { countByIds: vi.fn() };
    await assertRolesExist(roles as never, []);
    expect(roles.countByIds).not.toHaveBeenCalled();
  });
});
