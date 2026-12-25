import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { assertActiveBookingHolder } from './booking-events.helper.js';

const ACTOR_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_ID = '00000000-0000-4000-8000-000000000002';
const TX = {} as never;

describe('assertActiveBookingHolder (#1873)', () => {
  it('пропускает бронь на самого себя и активного сотрудника, отклоняет уволенного', async () => {
    const users = { filterActiveUserIds: vi.fn() };

    await expect(
      assertActiveBookingHolder(users as never, ACTOR_ID, ACTOR_ID, TX),
    ).resolves.toBeUndefined();
    expect(users.filterActiveUserIds).not.toHaveBeenCalled();

    users.filterActiveUserIds.mockResolvedValueOnce([OTHER_ID]);
    await expect(
      assertActiveBookingHolder(users as never, OTHER_ID, ACTOR_ID, TX),
    ).resolves.toBeUndefined();

    users.filterActiveUserIds.mockResolvedValueOnce([]);
    await expect(
      assertActiveBookingHolder(users as never, OTHER_ID, ACTOR_ID, TX),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      details: { field: 'holderUserId', reason: 'inactive' },
    });
  });
});
