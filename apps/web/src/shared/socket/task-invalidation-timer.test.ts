import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { TASK_EVENTS } from '@nodus/contracts';

import type { EchoAwareBatcher } from './echo-batcher.js';
import { pushTaskKeys } from './task-invalidation.js';

/** Проверяет, что все события времени и таймера инвалидируют открытые BI-виджеты (#1974). */
describe('pushTaskKeys: обновление BI-виджетов по событиям таймера (#1974)', () => {
  it('инвалидирует dashboard-widget при старте, паузе, продолжении, стопе и списании времени', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    for (const type of [
      TASK_EVENTS.TIMER_STARTED,
      TASK_EVENTS.TIMER_PAUSED,
      TASK_EVENTS.TIMER_RESUMED,
      TASK_EVENTS.TIMER_STOPPED,
      TASK_EVENTS.TIME_LOGGED,
    ]) {
      const keys: string[] = [];
      const batcher = {
        push: (key: readonly unknown[]) => keys.push(JSON.stringify(key)),
      } as unknown as EchoAwareBatcher;
      pushTaskKeys(batcher, client, type, { taskId: 't1' });
      expect(keys, type).toContain(JSON.stringify(['dashboard-widget']));
    }
  });
});
