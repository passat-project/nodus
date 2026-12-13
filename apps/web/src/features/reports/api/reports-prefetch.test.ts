import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

const apiMock = vi.hoisted(() => vi.fn());

vi.mock('../../../shared/api-client.js', () => ({
  api: apiMock,
}));

import { reportKeys } from '../../../shared/api/reports-keys.js';
import { prefetchReportDetail, prefetchReportsWorkspace } from './reports-prefetch.js';

describe('reports-prefetch (#1466)', () => {
  it('запрашивает деревья через query-параметр /reports/tree?section=... и прогревает первые отчёты', async () => {
    apiMock.mockReset();
    apiMock.mockImplementation((url: string) => {
      if (url === '/reports/tree?section=shared') {
        return Promise.resolve({
          section: 'shared',
          folders: [],
          reports: [{ id: 'rep-shared-1' }],
          sharedWithMe: [],
          favorites: [],
          canCreateReport: true,
          canCreateFolder: true,
        });
      }
      if (url === '/reports/tree?section=personal' || url === '/reports/tree?section=templates') {
        return Promise.resolve({
          section: url.endsWith('personal') ? 'personal' : 'templates',
          folders: [],
          reports: [],
          sharedWithMe: [],
          favorites: [],
          canCreateReport: true,
          canCreateFolder: true,
        });
      }
      if (url === '/reports?section=templates') {
        return Promise.resolve({ items: [], total: 0 });
      }
      if (url === '/reports/rep-shared-1') {
        return Promise.resolve({ id: 'rep-shared-1', title: 'Сводка' });
      }
      return Promise.reject(new Error(`Неожиданный URL: ${url}`));
    });

    const qc = new QueryClient();
    await prefetchReportsWorkspace(qc);

    expect(apiMock).toHaveBeenCalledWith('/reports/tree?section=shared', expect.any(Object));
    expect(apiMock).toHaveBeenCalledWith('/reports/tree?section=personal', expect.any(Object));
    expect(apiMock).toHaveBeenCalledWith('/reports/tree?section=templates', expect.any(Object));
    expect(apiMock).toHaveBeenCalledWith('/reports?section=templates', expect.any(Object));
    expect(apiMock).toHaveBeenCalledWith('/reports/rep-shared-1', expect.any(Object));
    expect(qc.getQueryData(reportKeys.detail('rep-shared-1'))).toEqual({
      id: 'rep-shared-1',
      title: 'Сводка',
    });

    await prefetchReportDetail(qc, 'rep-shared-1');
    expect(qc.getQueryData(reportKeys.detail('rep-shared-1'))).toBeDefined();
  });
});
