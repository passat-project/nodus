import { describe, expect, it, vi } from 'vitest';
import { REPORT_EVENTS } from '@nodus/contracts';

import { reportKeys } from '../api/reports-keys.js';
import type { KeyBatcher } from './invalidation-batcher.js';
import { pushReportKeys } from './report-invalidation.js';

/** Юнит-тесты WS-инвалидации кэша модуля «Отчёты» (#1466). */
describe('pushReportKeys (#1466)', () => {
  it('инвалидирует дерево, списки (ярус list), деталь (feed), а shares — только при ACCESS_CHANGED', () => {
    const push = vi.fn();
    const batcher = { push } as unknown as KeyBatcher;

    const handled = pushReportKeys(batcher, REPORT_EVENTS.UPDATED, {
      reportId: 'rep-42',
      section: 'shared',
    });

    expect(handled).toBe(true);
    expect(push).toHaveBeenCalledWith(reportKeys.trees(), 'list');
    expect(push).toHaveBeenCalledWith(reportKeys.lists(), 'list');
    expect(push).toHaveBeenCalledWith(reportKeys.detail('rep-42'), 'feed');
    expect(push).not.toHaveBeenCalledWith(reportKeys.shares('rep-42'), expect.anything());

    push.mockClear();
    pushReportKeys(batcher, REPORT_EVENTS.ACCESS_CHANGED, {
      reportId: 'rep-42',
      section: 'shared',
    });
    expect(push).toHaveBeenCalledWith(reportKeys.shares('rep-42'), 'feed');

    push.mockClear();
    pushReportKeys(batcher, REPORT_EVENTS.FOLDER_CHANGED, { folderId: 'f-1', section: 'shared' });
    expect(push).toHaveBeenCalledWith(reportKeys.details(), 'list');
  });

  it('игнорирует события других доменов', () => {
    const push = vi.fn();
    const batcher = { push } as unknown as KeyBatcher;
    expect(pushReportKeys(batcher, 'task.updated', { taskId: 't-1' })).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });
});
