import { describe, expect, it } from 'vitest';

import { listConversationsQuerySchema } from './chat.schemas.js';
import {
  listProjectConversationsQuerySchema,
  listProjectMessengerQuerySchema,
} from './project-space.schemas.js';
import {
  EMPTY_UNREAD_BUCKETS,
  hasActionableUnread,
  unreadPriorityRank,
} from './unread-buckets.schemas.js';

describe('unread-buckets helpers (#1510, #1511)', () => {
  it('hasActionableUnread игнорирует только quiet и реагирует на urgent/important/normal', () => {
    expect(hasActionableUnread(EMPTY_UNREAD_BUCKETS)).toBe(false);
    expect(hasActionableUnread({ urgent: 0, important: 0, normal: 0, quiet: 12 })).toBe(false);
    expect(hasActionableUnread({ urgent: 0, important: 0, normal: 1, quiet: 0 })).toBe(true);
    expect(hasActionableUnread({ urgent: 0, important: 1, normal: 0, quiet: 0 })).toBe(true);
    expect(hasActionableUnread({ urgent: 1, important: 0, normal: 0, quiet: 0 })).toBe(true);
  });

  it('unreadPriorityRank возвращает строгую иерархию 3 > 2 > 1 > 0', () => {
    expect(unreadPriorityRank(EMPTY_UNREAD_BUCKETS)).toBe(0);
    expect(unreadPriorityRank({ urgent: 0, important: 0, normal: 0, quiet: 9 })).toBe(0);
    expect(unreadPriorityRank({ urgent: 0, important: 0, normal: 4, quiet: 9 })).toBe(1);
    expect(unreadPriorityRank({ urgent: 0, important: 2, normal: 4, quiet: 9 })).toBe(2);
    expect(unreadPriorityRank({ urgent: 1, important: 2, normal: 4, quiet: 9 })).toBe(3);
  });

  it('query-флаги unreadOnly и includeClosed корректно парсят строки "false"/"true" через stringbool', () => {
    expect(
      listProjectMessengerQuerySchema.parse({ unreadOnly: 'false', includeClosed: '0' }),
    ).toMatchObject({ unreadOnly: false, includeClosed: false });
    expect(
      listProjectMessengerQuerySchema.parse({ unreadOnly: 'true', includeClosed: '1' }),
    ).toMatchObject({ unreadOnly: true, includeClosed: true });
    expect(
      listProjectConversationsQuerySchema.parse({
        kind: 'task',
        unreadOnly: 'false',
        includeClosed: 'false',
      }),
    ).toMatchObject({ unreadOnly: false, includeClosed: false });
    expect(
      listConversationsQuerySchema.parse({ unreadOnly: 'false', includeClosed: 'false' }),
    ).toMatchObject({ unreadOnly: false, includeClosed: false });
  });
});
