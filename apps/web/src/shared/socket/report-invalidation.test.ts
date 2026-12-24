import { describe, expect, it, vi } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { REPORT_EVENTS } from '@nodus/contracts';

import { reportKeys } from '../api/reports-keys.js';
import {
  loadDashboardDraft,
  saveDashboardDraft,
} from '../dashboard/model/dashboard-editor-draft.js';
import type { KeyBatcher } from './invalidation-batcher.js';
import { pushReportKeys } from './report-invalidation.js';
import {
  invalidateAfterReconnect,
  invalidateAfterRoleAccessChanged,
} from './socket-data-listeners.js';

/** Юнит-тесты WS-инвалидации кэша модуля «Отчёты» (#1466, W12-15). */
describe('pushReportKeys (#1466, W12-15)', () => {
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

  it('при REPORT_EVENTS.DELETED чистит неактивные кэши, инвалидирует активные и удаляет черновик без 404-шторма', () => {
    const push = vi.fn();
    const removeQueries = vi.fn();
    const invalidateQueries = vi.fn(() => Promise.resolve());
    const batcher = { push } as unknown as KeyBatcher;
    const qc = { removeQueries, invalidateQueries } as unknown as QueryClient;
    saveDashboardDraft(
      'rep-del',
      {
        draft: {
          schemaVersion: 2,
          defaults: { period: '30d' },
          layoutSettings: { widthMode: 'standard' },
          globalFilters: [],
          pages: [{ id: 'p-1', title: 'Основная', widgets: [] }],
        },
        past: [],
        future: [],
      },
      1,
    );

    const handled = pushReportKeys(batcher, REPORT_EVENTS.DELETED, { reportId: 'rep-del' }, qc);

    expect(handled).toBe(true);
    expect(removeQueries).toHaveBeenCalledWith({
      queryKey: reportKeys.detail('rep-del'),
      type: 'inactive',
    });
    expect(removeQueries).toHaveBeenCalledWith({
      queryKey: reportKeys.shares('rep-del'),
      type: 'inactive',
    });
    expect(removeQueries).toHaveBeenCalledWith({
      queryKey: reportKeys.usage('rep-del'),
      type: 'inactive',
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: reportKeys.detail('rep-del'),
      refetchType: 'active',
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: reportKeys.shares('rep-del'),
      refetchType: 'active',
    });
    expect(push).not.toHaveBeenCalledWith(reportKeys.detail('rep-del'), expect.anything());
    expect(loadDashboardDraft('rep-del')).toBeNull();
  });

  it('invalidateAfterReconnect и invalidateAfterRoleAccessChanged сбрасывают кэш отчётов и BI-виджетов', () => {
    const invalidateQueries = vi.fn(() => Promise.resolve());
    const qc = { invalidateQueries } as unknown as QueryClient;

    invalidateAfterReconnect(qc);
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: reportKeys.all });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['dashboard-widget'] });

    invalidateQueries.mockClear();
    invalidateAfterRoleAccessChanged(qc);
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: reportKeys.all });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['dashboard-widget'] });
  });

  it('игнорирует события других доменов', () => {
    const push = vi.fn();
    const batcher = { push } as unknown as KeyBatcher;
    expect(pushReportKeys(batcher, 'task.updated', { taskId: 't-1' })).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });
});
