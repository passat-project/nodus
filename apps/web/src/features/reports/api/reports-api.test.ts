import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetSessionState } from '../../../shared/session-reset.js';

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  apiBlob: vi.fn(),
  apiUpload: vi.fn(),
}));

vi.mock('../../../shared/api-client.js', () => ({
  api: (...args: unknown[]) => mocks.api(...args),
  apiBlob: (...args: unknown[]) => mocks.apiBlob(...args),
  apiUpload: (...args: unknown[]) => mocks.apiUpload(...args),
}));

import {
  createReport,
  createReportFolder,
  deleteReport,
  deleteReportFolder,
  drilldownReportWidget,
  exportReportXlsx,
  fetchBuilderSchema,
  fetchReportDetail,
  fetchReportShares,
  fetchReportSources,
  fetchReportTree,
  fetchReportUsage,
  fetchReportsList,
  queryReportWidget,
  saveReportDocument,
  toggleReportFavorite,
  updateReportFolder,
  updateReportMeta,
  updateReportShares,
  uploadReportMedia,
} from './reports-api.js';

afterEach(() => {
  mocks.api.mockReset();
  mocks.apiBlob.mockReset();
  mocks.apiUpload.mockReset();
  vi.unstubAllGlobals();
});

/** Юнит-тесты клиентских функций API раздела «Отчёты» (`reports-api.ts`). */
describe('reports-api', () => {
  it('выполняет запросы чтения дерева, списка, деталей, шаринга, usage, схемы и источников', async () => {
    const controller = new AbortController();
    mocks.api.mockResolvedValue({});

    await fetchReportTree('shared', controller.signal);
    expect(mocks.api).toHaveBeenCalledWith('/reports/tree?section=shared', {
      signal: controller.signal,
    });

    await fetchReportsList({});
    expect(mocks.api).toHaveBeenCalledWith('/reports', { signal: undefined });

    await fetchReportsList(
      { section: 'templates', scopeKind: 'project', projectId: 'p-1' },
      controller.signal,
    );
    expect(mocks.api).toHaveBeenCalledWith(
      '/reports?section=templates&scopeKind=project&projectId=p-1',
      { signal: controller.signal },
    );

    await fetchReportDetail('r-1', controller.signal);
    expect(mocks.api).toHaveBeenCalledWith('/reports/r-1', { signal: controller.signal });

    await fetchReportUsage('r-1', controller.signal);
    expect(mocks.api).toHaveBeenCalledWith('/reports/r-1/usage', { signal: controller.signal });

    await fetchReportShares('r-1', controller.signal);
    expect(mocks.api).toHaveBeenCalledWith('/reports/r-1/shares', { signal: controller.signal });

    await fetchBuilderSchema(controller.signal);
    expect(mocks.api).toHaveBeenCalledWith('/reports/builder/schema', {
      signal: controller.signal,
    });

    await fetchReportSources(controller.signal);
    expect(mocks.api).toHaveBeenCalledWith('/home/sources', { signal: controller.signal });
  });

  it('выполняет мутации отчётов, папок, шаринга и избранного', async () => {
    mocks.api.mockResolvedValue({});

    const createBody = {
      section: 'personal' as const,
      scopeKind: 'company' as const,
      title: 'А',
      icon: 'chart' as const,
    };
    await createReport(createBody);
    expect(mocks.api).toHaveBeenCalledWith('/reports', { method: 'POST', body: createBody });

    await updateReportMeta('r-1', { title: 'Б' });
    expect(mocks.api).toHaveBeenCalledWith('/reports/r-1', {
      method: 'PATCH',
      body: { title: 'Б' },
    });

    const docBody = {
      expectedRevision: 1,
      document: { schemaVersion: 1 as const, defaults: { period: '30d' as const }, widgets: [] },
    };
    await saveReportDocument('r-1', docBody);
    expect(mocks.api).toHaveBeenCalledWith('/reports/r-1/document', {
      method: 'PUT',
      body: docBody,
    });

    await deleteReport('r-1');
    expect(mocks.api).toHaveBeenCalledWith('/reports/r-1', { method: 'DELETE' });

    await createReportFolder({ section: 'shared', name: 'ПТО' });
    expect(mocks.api).toHaveBeenCalledWith('/reports/folders', {
      method: 'POST',
      body: { section: 'shared', name: 'ПТО' },
    });

    await updateReportFolder('f-1', { name: 'ГИПы' });
    expect(mocks.api).toHaveBeenCalledWith('/reports/folders/f-1', {
      method: 'PATCH',
      body: { name: 'ГИПы' },
    });

    await deleteReportFolder('f-1');
    expect(mocks.api).toHaveBeenCalledWith('/reports/folders/f-1', { method: 'DELETE' });

    await updateReportShares('r-1', {
      rules: [{ subjectKind: 'all', subjectId: null, level: 'view' }],
    });
    expect(mocks.api).toHaveBeenCalledWith('/reports/r-1/shares', {
      method: 'PUT',
      body: { rules: [{ subjectKind: 'all', subjectId: null, level: 'view' }] },
    });

    await toggleReportFavorite('r-1', true);
    expect(mocks.api).toHaveBeenCalledWith('/reports/r-1/favorite', { method: 'POST', body: {} });

    await toggleReportFavorite('r-1', false);
    expect(mocks.api).toHaveBeenCalledWith('/reports/r-1/favorite', { method: 'DELETE' });
  });

  it('выполняет запросы виджетов (query, drilldown), загрузку медиа и экспорт xlsx', async () => {
    mocks.api.mockResolvedValue({});
    const widgetQuery = {
      kind: 'kpi' as const,
      source: 'tasks' as const,
      metric: 'tasks_total' as const,
      period: '30d' as const,
    };

    await queryReportWidget('r-1', widgetQuery);
    expect(mocks.api).toHaveBeenCalledWith('/reports/r-1/widgets/query', {
      method: 'POST',
      body: widgetQuery,
      signal: undefined,
    });

    await drilldownReportWidget('r-1', { query: widgetQuery, limit: 25 });
    expect(mocks.api).toHaveBeenCalledWith('/reports/r-1/widgets/drilldown', {
      method: 'POST',
      body: { query: widgetQuery, limit: 25 },
      signal: undefined,
    });

    const file = new File(['img'], 'photo.png', { type: 'image/png' });
    mocks.apiUpload.mockResolvedValue({ fileId: 'f-1', url: '/files/f-1' });
    const uploaded = await uploadReportMedia('r-1', file);
    expect(uploaded).toEqual({ fileId: 'f-1', url: '/files/f-1' });
    const [, form] = mocks.apiUpload.mock.calls[0] as [string, FormData];
    expect(mocks.apiUpload).toHaveBeenCalledWith('/reports/r-1/media', expect.any(FormData));
    expect(form.get('size')).toBe(String(file.size));
    expect(form.get('file')).toBe(file);

    const anchor = { href: '', download: '', click: vi.fn() };
    const createObjectURL = vi.fn(() => 'blob:mock-url');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('document', { createElement: vi.fn(() => anchor) });
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });

    mocks.apiBlob.mockResolvedValue({ blob: new Blob(['x']), fileName: '' });
    vi.useFakeTimers();
    try {
      await exportReportXlsx('r-1', 'Отчёт: 2026!');
      vi.advanceTimersByTime(1000);
    } finally {
      vi.useRealTimers();
    }
    expect(mocks.apiBlob).toHaveBeenCalledWith('/reports/r-1/export.xlsx', {
      method: 'POST',
      body: {},
      signal: expect.any(AbortSignal),
    });
    expect(anchor.download).toBe('Отчёт_2026_.xlsx');
    expect(anchor.click).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-url');
  });

  it('exportReportXlsx отменяет запрос и не инициирует скачивание после resetSessionState', async () => {
    let capturedSignal: AbortSignal | undefined;
    let resolveBlob!: (val: { blob: Blob; fileName: string }) => void;
    mocks.apiBlob.mockImplementationOnce(
      (_path: string, opts?: { signal?: AbortSignal }) =>
        new Promise<{ blob: Blob; fileName: string }>((resolve) => {
          capturedSignal = opts?.signal;
          resolveBlob = resolve;
        }),
    );
    const click = vi.fn();
    vi.stubGlobal('document', { createElement: vi.fn(() => ({ href: '', download: '', click })) });

    const promise = exportReportXlsx('r-secret', 'Секретный');
    expect(capturedSignal?.aborted).toBe(false);
    resetSessionState('user-a');
    expect(capturedSignal?.aborted).toBe(true);
    resolveBlob({ blob: new Blob(['data']), fileName: 'secret.xlsx' });

    await expect(promise).resolves.toBe('aborted');
    expect(click).not.toHaveBeenCalled();
  });
});
