// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({
  fetchReportTree: vi.fn(),
  fetchReportsList: vi.fn(),
  fetchReportDetail: vi.fn(),
  fetchBuilderSchema: vi.fn(),
  fetchReportSources: vi.fn(),
  fetchReportUsage: vi.fn(),
  fetchReportShares: vi.fn(),
  createReport: vi.fn(),
  updateReportMeta: vi.fn(),
  saveReportDocument: vi.fn(),
  deleteReport: vi.fn(),
  createReportFolder: vi.fn(),
  updateReportFolder: vi.fn(),
  deleteReportFolder: vi.fn(),
  updateReportShares: vi.fn(),
  toggleReportFavorite: vi.fn(),
}));

vi.mock('./reports-api.js', () => ({
  fetchReportTree: apiMocks.fetchReportTree,
  fetchReportsList: apiMocks.fetchReportsList,
  fetchReportDetail: apiMocks.fetchReportDetail,
  fetchBuilderSchema: apiMocks.fetchBuilderSchema,
  fetchReportSources: apiMocks.fetchReportSources,
  fetchReportUsage: apiMocks.fetchReportUsage,
  fetchReportShares: apiMocks.fetchReportShares,
  createReport: apiMocks.createReport,
  updateReportMeta: apiMocks.updateReportMeta,
  saveReportDocument: apiMocks.saveReportDocument,
  deleteReport: apiMocks.deleteReport,
  createReportFolder: apiMocks.createReportFolder,
  updateReportFolder: apiMocks.updateReportFolder,
  deleteReportFolder: apiMocks.deleteReportFolder,
  updateReportShares: apiMocks.updateReportShares,
  toggleReportFavorite: apiMocks.toggleReportFavorite,
}));

import {
  useBuilderSchema,
  useCreateReport,
  useCreateReportFolder,
  useDeleteReport,
  useDeleteReportFolder,
  useReportDetail,
  useReportShares,
  useReportSources,
  useReportTree,
  useReportUsage,
  useReportsList,
  useSaveReportDocument,
  useToggleReportFavorite,
  useUpdateReportFolder,
  useUpdateReportMeta,
  useUpdateReportShares,
} from './reports-queries.js';

/** Создаёт обёртку QueryClientProvider для тестирования хуков TanStack Query. */
function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
  const setSpy = vi.spyOn(qc, 'setQueryData');
  const removeSpy = vi.spyOn(qc, 'removeQueries');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { wrapper, invalidateSpy, setSpy, removeSpy };
}

describe('reports-queries', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.fetchReportTree.mockResolvedValue({ folders: [], reports: [] });
    apiMocks.fetchReportsList.mockResolvedValue({ items: [] });
    apiMocks.fetchReportDetail.mockResolvedValue({ id: 'r1' });
    apiMocks.fetchBuilderSchema.mockResolvedValue({ entities: [] });
    apiMocks.fetchReportSources.mockResolvedValue({ sources: [] });
    apiMocks.fetchReportUsage.mockResolvedValue({ projectTypes: [] });
    apiMocks.fetchReportShares.mockResolvedValue({ rules: [] });
  });

  it('загружает дерево, список, деталь, схему, источники, usage и shares', async () => {
    const { wrapper } = makeWrapper();
    const q1 = renderHook(() => useReportTree('shared'), { wrapper });
    const q2 = renderHook(() => useReportsList({ section: 'templates' }), { wrapper });
    const q3 = renderHook(() => useReportDetail('r1'), { wrapper });
    const q4 = renderHook(() => useBuilderSchema(true), { wrapper });
    const q5 = renderHook(() => useReportSources(true), { wrapper });
    const q6 = renderHook(() => useReportUsage('r1'), { wrapper });
    const q7 = renderHook(() => useReportShares('r1'), { wrapper });

    await waitFor(() => {
      expect(q1.result.current.isSuccess).toBe(true);
      expect(q2.result.current.isSuccess).toBe(true);
      expect(q3.result.current.isSuccess).toBe(true);
      expect(q4.result.current.isSuccess).toBe(true);
      expect(q5.result.current.isSuccess).toBe(true);
      expect(q6.result.current.isSuccess).toBe(true);
      expect(q7.result.current.isSuccess).toBe(true);
    });
  });

  it('мутации отчётов, папок, шаринга и избранного синхронизируют кэш', async () => {
    apiMocks.createReport.mockResolvedValue({ id: 'r1' });
    apiMocks.updateReportMeta.mockResolvedValue({ id: 'r1' });
    apiMocks.saveReportDocument.mockResolvedValue({ id: 'r1', revision: 2 });
    apiMocks.deleteReport.mockResolvedValue(undefined);
    apiMocks.createReportFolder.mockResolvedValue({ id: 'f1' });
    apiMocks.updateReportFolder.mockResolvedValue({ id: 'f1' });
    apiMocks.deleteReportFolder.mockResolvedValue(undefined);
    apiMocks.updateReportShares.mockResolvedValue({ rules: [] });
    apiMocks.toggleReportFavorite.mockResolvedValue(undefined);

    const { wrapper, invalidateSpy, setSpy, removeSpy } = makeWrapper();
    const createRep = renderHook(() => useCreateReport(), { wrapper });
    await createRep.result.current.mutateAsync({ title: 'A', section: 'personal' } as never);
    const updateMeta = renderHook(() => useUpdateReportMeta(), { wrapper });
    await updateMeta.result.current.mutateAsync({ id: 'r1', body: { title: 'B' } });
    const saveDoc = renderHook(() => useSaveReportDocument(), { wrapper });
    await saveDoc.result.current.mutateAsync({
      id: 'r1',
      body: { expectedRevision: 1, document: {} } as never,
    });
    const delRep = renderHook(() => useDeleteReport(), { wrapper });
    await delRep.result.current.mutateAsync('r1');
    const createFld = renderHook(() => useCreateReportFolder(), { wrapper });
    await createFld.result.current.mutateAsync({ section: 'personal', name: 'F' });
    const updateFld = renderHook(() => useUpdateReportFolder(), { wrapper });
    await updateFld.result.current.mutateAsync({ id: 'f1', body: { name: 'F2' } });
    const delFld = renderHook(() => useDeleteReportFolder(), { wrapper });
    await delFld.result.current.mutateAsync('f1');
    const updShares = renderHook(() => useUpdateReportShares(), { wrapper });
    await updShares.result.current.mutateAsync({ id: 'r1', body: { rules: [] } });
    const fav = renderHook(() => useToggleReportFavorite(), { wrapper });
    await fav.result.current.mutateAsync({ id: 'r1', isFavorite: true });

    expect(setSpy).toHaveBeenCalled();
    expect(removeSpy).toHaveBeenCalled();
    expect(invalidateSpy).toHaveBeenCalled();
  });
});
