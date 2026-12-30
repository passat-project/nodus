import { describe, expect, it, vi } from 'vitest';

import { queryTaskUnreadBuckets } from './conversations-unread.helper.js';
import { MessageAccessProvider } from '../message-access.provider.js';

const USER_ID = '00000000-0000-4000-8000-000000000011';
const T1 = '00000000-0000-4000-8000-000000000101';
const T2 = '00000000-0000-4000-8000-000000000102';
const T3 = '00000000-0000-4000-8000-000000000103';

describe('queryTaskUnreadBuckets и MessageAccessProvider.taskUnreadBuckets (#2068)', () => {
  it('возвращает пустую Map без SQL-запроса для пустого списка задач', async () => {
    const queryRaw = vi.fn();
    const res = await queryTaskUnreadBuckets({ $queryRaw: queryRaw } as never, [], USER_ID);
    expect(res.size).toBe(0);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('раскладывает 4 уровня непрочитанных по taskId и отбрасывает полностью прочитанные задачи', async () => {
    const queryRaw = vi.fn(async () => [
      { task_id: T1, unread_urgent: 1, unread_important: 2, unread_normal: 0, unread_quiet: 0 },
      { task_id: T2, unread_urgent: 0, unread_important: 0, unread_normal: 0, unread_quiet: 0 },
      { task_id: T3, unread_urgent: 0, unread_important: 0, unread_normal: 4, unread_quiet: 1 },
    ]);
    const provider = new MessageAccessProvider({ $queryRaw: queryRaw } as never);
    const map = await provider.taskUnreadBuckets([T1, T2, T3, T1], USER_ID);

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(map.get(T1)).toEqual({ urgent: 1, important: 2, normal: 0, quiet: 0 });
    expect(map.has(T2)).toBe(false);
    expect(map.get(T3)).toEqual({ urgent: 0, important: 0, normal: 4, quiet: 1 });
  });
});
