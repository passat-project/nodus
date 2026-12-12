import { describe, expect, it, vi } from 'vitest';
import { REPORT_EVENTS } from '@nodus/contracts';

import { reportKeys } from '../api/reports-keys.js';
import type { KeyBatcher } from './invalidation-batcher.js';
import { pushReportKeys } from './report-invalidation.js';

/** Юнит-тесты WS-инвалидации кэша модуля «Отчёты» (#1466). */
describe('pushReportKeys (#1466)', () => {
  it('инвалидирует дерево, списки, деталь и правила доступа по событию report.updated', () => {
    const push = vi.fn();
    const batcher = { push } as unknown as KeyBatcher;

    const handled = pushReportKeys(batcher, REPORT_EVENTS.UPDATED, {
      reportId: 'rep-42',
      section: 'shared',
    });

    expect(handled).toBe(true);
    expect(push).toHaveBeenCalledWith(reportKeys.trees(), 'feed');
    expect(push).toHaveBeenCalledWith(reportKeys.lists(), 'feed');
    expect(push).toHaveBeenCalledWith(reportKeys.detail('rep-42'), 'feed');
    expect(push).toHaveBeenCalledWith(reportKeys.shares('rep-42'), 'feed');
  });

  it('игнорирует события других доменов', () => {
    const push = vi.fn();
    const batcher = { push } as unknown as KeyBatcher;
    expect(pushReportKeys(batcher, 'task.updated', { taskId: 't-1' })).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });
});
