import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateReportBody,
  CreateReportFolderBody,
  ReportDetail,
  ReportSection,
  ReportSummary,
  ReportTreeResponse,
  SaveDashboardBody,
  UpdateReportBody,
  UpdateReportFolderBody,
  UpdateReportSharesBody,
} from '@nodus/contracts';

import { homeKeys } from '../../../shared/api/home-keys.js';
import { reportKeys } from '../../../shared/api/reports-keys.js';
import { clearDashboardDraft } from '../../../shared/dashboard/index.js';
import {
  createReport,
  createReportFolder,
  deleteReport,
  deleteReportFolder,
  fetchBuilderSchema,
  fetchReportDetail,
  fetchReportShares,
  fetchReportSources,
  fetchReportTree,
  fetchReportUsage,
  fetchReportsList,
  saveReportDocument,
  toggleReportFavorite,
  updateReportFolder,
  updateReportMeta,
  updateReportShares,
} from './reports-api.js';

/** Дерево папок и отчётов для вкладки (`shared` | `personal` | `templates`); `keepPreviousData` исключает мерцание при смене вкладок. */
export function useReportTree(section: ReportSection, enabled = true) {
  return useQuery({
    queryKey: reportKeys.tree(section),
    queryFn: ({ signal }) => fetchReportTree(section, signal),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}

/** Список доступных отчётов/шаблонов (например, для пикера в Проектах и Типах проектов). */
export function useReportsList(
  params: { section?: ReportSection; scopeKind?: string; projectId?: string },
  enabled = true,
) {
  return useQuery({
    queryKey: reportKeys.list(params),
    queryFn: ({ signal }) => fetchReportsList(params, signal),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}

/** Детальный отчёт с документом полотна и вычисленными правами; `keepPreviousData` удерживает экран плавным без скелетона при переключении отчётов. */
export function useReportDetail(id: string | undefined) {
  return useQuery({
    queryKey: reportKeys.detail(id ?? ''),
    queryFn: ({ signal }) => fetchReportDetail(id!, signal),
    enabled: Boolean(id),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}

/** Схема доступных сущностей и полей конструктора. */
export function useBuilderSchema(enabled = true) {
  return useQuery({
    queryKey: reportKeys.builderSchema(),
    queryFn: ({ signal }) => fetchBuilderSchema(signal),
    enabled,
    staleTime: 120_000,
  });
}

/** Справочник BI-источников и открытых каналов. */
export function useReportSources(enabled = true) {
  return useQuery({
    queryKey: homeKeys.sources(),
    queryFn: ({ signal }) => fetchReportSources(signal),
    enabled,
    staleTime: 120_000,
  });
}

/** Привязки шаблона к типам проектов (для диалога удаления). */
export function useReportUsage(id: string | null) {
  return useQuery({
    queryKey: reportKeys.usage(id ?? ''),
    queryFn: ({ signal }) => fetchReportUsage(id!, signal),
    enabled: Boolean(id),
    staleTime: 10_000,
  });
}

/** Правила шаринга отчёта. */
export function useReportShares(id: string | null) {
  return useQuery({
    queryKey: reportKeys.shares(id ?? ''),
    queryFn: ({ signal }) => fetchReportShares(id!, signal),
    enabled: Boolean(id),
    staleTime: 15_000,
  });
}

/** Создание отчёта с обновлением дерева и списков. */
export function useCreateReport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateReportBody) => createReport(body),
    onSuccess: (created) => {
      qc.setQueryData(reportKeys.detail(created.id), created);
      void qc.invalidateQueries({ queryKey: reportKeys.trees() });
      void qc.invalidateQueries({ queryKey: reportKeys.lists() });
    },
  });
}

/** Обновление метаданных отчёта (переименование, перенос в папку). */
export function useUpdateReportMeta() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateReportBody }) =>
      updateReportMeta(id, body),
    onSuccess: (updated) => {
      qc.setQueryData(reportKeys.detail(updated.id), updated);
      void qc.invalidateQueries({ queryKey: reportKeys.trees() });
      void qc.invalidateQueries({ queryKey: reportKeys.lists() });
    },
  });
}

/** Сохранение документа полотна отчёта с проверкой ревизии (id берётся из variables без stale closure). */
export function useSaveReportDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: SaveDashboardBody }) =>
      saveReportDocument(id, body),
    onSuccess: (updated, { id }) => {
      qc.setQueryData(reportKeys.detail(id), updated);
    },
  });
}

/** Удаление отчёта / шаблона с синхронной очисткой кэшей дерева, списков и черновика. */
export function useDeleteReport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteReport(id),
    onSuccess: (_res, id) => {
      qc.removeQueries({ queryKey: reportKeys.detail(id) });
      qc.removeQueries({ queryKey: reportKeys.shares(id) });
      qc.removeQueries({ queryKey: reportKeys.usage(id) });
      clearDashboardDraft(id);
      for (const [key, tree] of qc.getQueriesData<ReportTreeResponse>({
        queryKey: reportKeys.trees(),
      })) {
        if (!tree) continue;
        qc.setQueryData<ReportTreeResponse>(key, {
          ...tree,
          reports: tree.reports.filter((item) => item.id !== id),
          sharedWithMe: tree.sharedWithMe.filter((item) => item.id !== id),
          favorites: tree.favorites.filter((item) => item.id !== id),
        });
      }
      for (const [key, list] of qc.getQueriesData<{ items: ReportSummary[] }>({
        queryKey: reportKeys.lists(),
      })) {
        if (!list || !Array.isArray(list.items)) continue;
        qc.setQueryData(key, {
          ...list,
          items: list.items.filter((item) => item.id !== id),
        });
      }
      void qc.invalidateQueries({ queryKey: reportKeys.trees() });
      void qc.invalidateQueries({ queryKey: reportKeys.lists() });
    },
  });
}

/** Создание папки отчётов. */
export function useCreateReportFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateReportFolderBody) => createReportFolder(body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: reportKeys.trees() });
    },
  });
}

/** Обновление / переименование / перенос папки. */
export function useUpdateReportFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateReportFolderBody }) =>
      updateReportFolder(id, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: reportKeys.trees() });
      void qc.invalidateQueries({ queryKey: reportKeys.details() });
    },
  });
}

/** Удаление папки (с переносом детей вверх). */
export function useDeleteReportFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteReportFolder(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: reportKeys.trees() });
      void qc.invalidateQueries({ queryKey: reportKeys.details() });
    },
  });
}

/** Обновление правил шаринга отчёта (id берётся из variables без stale closure). */
export function useUpdateReportShares() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateReportSharesBody }) =>
      updateReportShares(id, body),
    onSuccess: (data, { id }) => {
      qc.setQueryData(reportKeys.shares(id), data);
      // Синхронно обновляем `sharesCount` в кэше детали, чтобы бейдж приватности «Только вы» обновлялся без F5 (#1843).
      qc.setQueryData<ReportDetail>(reportKeys.detail(id), (prev) =>
        prev ? { ...prev, ...(prev.canShare ? { sharesCount: data.rules.length } : {}) } : prev,
      );
      void qc.invalidateQueries({ queryKey: reportKeys.detail(id) });
      void qc.invalidateQueries({ queryKey: reportKeys.trees() });
    },
  });
}

/** Закрепить/снять «Избранное» с оптимистичным обновлением кэша и откатом при ошибке (I4). */
export function useToggleReportFavorite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, isFavorite }: { id: string; isFavorite: boolean }) =>
      toggleReportFavorite(id, isFavorite),
    onMutate: async ({ id, isFavorite }) => {
      await Promise.all([
        qc.cancelQueries({ queryKey: reportKeys.detail(id) }),
        qc.cancelQueries({ queryKey: reportKeys.trees() }),
      ]);
      const prevDetail = qc.getQueryData<ReportDetail>(reportKeys.detail(id));
      const prevTrees = qc.getQueriesData<ReportTreeResponse>({ queryKey: reportKeys.trees() });

      if (prevDetail) {
        qc.setQueryData<ReportDetail>(reportKeys.detail(id), { ...prevDetail, isFavorite });
      }
      const patchItem = (item: ReportSummary): ReportSummary =>
        item.id === id ? { ...item, isFavorite } : item;
      for (const [key, tree] of prevTrees) {
        if (!tree) continue;
        const reports = tree.reports.map(patchItem);
        const sharedWithMe = tree.sharedWithMe.map(patchItem);
        const existingFav = tree.favorites.find((f) => f.id === id);
        const sourceItem =
          reports.find((r) => r.id === id) ?? sharedWithMe.find((r) => r.id === id) ?? existingFav;
        const favorites = isFavorite
          ? existingFav
            ? tree.favorites.map(patchItem)
            : sourceItem
              ? [{ ...sourceItem, isFavorite: true }, ...tree.favorites]
              : tree.favorites
          : tree.favorites.filter((f) => f.id !== id);
        qc.setQueryData<ReportTreeResponse>(key, { ...tree, reports, sharedWithMe, favorites });
      }
      return { prevDetail, prevTrees };
    },
    onError: (_err, { id }, ctx) => {
      if (ctx?.prevDetail !== undefined) {
        qc.setQueryData(reportKeys.detail(id), ctx.prevDetail);
      }
      for (const [key, tree] of ctx?.prevTrees ?? []) {
        qc.setQueryData(key, tree);
      }
    },
    onSettled: (_res, _err, { id }) => {
      void qc.invalidateQueries({ queryKey: reportKeys.detail(id) });
      void qc.invalidateQueries({ queryKey: reportKeys.trees() });
    },
  });
}
