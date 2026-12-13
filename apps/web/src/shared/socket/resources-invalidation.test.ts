import { describe, expect, it, vi } from 'vitest';
import { RESOURCE_EVENTS } from '@nodus/contracts';

import { calendarKeys } from '../calendar/calendar-keys.js';
import { customFieldsKeys } from '../custom-fields/queries.js';
import { pushResourceKeys } from './resources-invalidation.js';

describe('resources-invalidation: WS-инвалидация кэша ресурсов и броней', () => {
  it('игнорирует чужие события и инвалидирует точечные ключи по типу события', () => {
    const push = vi.fn();
    const batcher = { push } as never;

    expect(pushResourceKeys(batcher, 'task.created', {})).toBe(false);
    expect(push).not.toHaveBeenCalled();

    expect(pushResourceKeys(batcher, RESOURCE_EVENTS.TYPE_CHANGED, { typeId: 't1' })).toBe(true);
    expect(push).toHaveBeenCalledWith(calendarKeys.typesRoot(), 'list');
    expect(push).toHaveBeenCalledWith(customFieldsKeys.all, 'list');

    push.mockClear();
    expect(pushResourceKeys(batcher, RESOURCE_EVENTS.BOOKING_CREATED, { bookingId: 'b1' })).toBe(
      true,
    );
    expect(push).toHaveBeenCalledWith(calendarKeys.bookingsRoot(), 'list');
    expect(push).toHaveBeenCalledWith(calendarKeys.resourcesRoot(), 'list');
    expect(push).toHaveBeenCalledWith(calendarKeys.bookingDetailRoot(), 'feed');
  });
});
