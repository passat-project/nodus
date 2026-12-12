import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateReportBody,
  CreateReportFolderBody,
  ReportSection,
  SaveDashboardBody,
  UpdateReportBody,
  UpdateReportFolderBody,
  UpdateReportSharesBody,
} from '@nodus/contracts';

import { homeKeys } from '../../../shared/api/home-keys.js';
import { reportKeys } from '../../../shared/api/reports-keys.js';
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

/** Дерево папок и отчётов для вкладки (`shared` | `personal` | `templates`). */
export function useReportTree(section: ReportSection) {
  return useQuery({
    queryKey: reportKeys.tree(section),
    queryFn: ({ signal }) => fetchReportTree(section, signal),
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
    staleTime: 30_000,
  });
}

/** Детальный отчёт с документом полотна и вычисленными правами. */
export function useReportDetail(id: string | undefined) {
  return useQuery({
    queryKey: reportKeys.detail(id ?? ''),
    queryFn: ({ signal }) => fetchReportDetail(id!, signal),
    enabled: Boolean(id),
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

/** Сохранение документа полотна отчёта с проверкой ревизии. */
export function useSaveReportDocument(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: SaveDashboardBody) => saveReportDocument(id, body),
    onSuccess: (updated) => {
      qc.setQueryData(reportKeys.detail(id), updated);
    },
  });
}

/** Удаление отчёта / шаблона. */
export function useDeleteReport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteReport(id),
    onSuccess: (_res, id) => {
      qc.removeQueries({ queryKey: reportKeys.detail(id) });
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
    },
  });
}

/** Обновление правил шаринга отчёта. */
export function useUpdateReportShares(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateReportSharesBody) => updateReportShares(id, body),
    onSuccess: (data) => {
      qc.setQueryData(reportKeys.shares(id), data);
      void qc.invalidateQueries({ queryKey: reportKeys.trees() });
    },
  });
}

/** Закрепить/снять «Избранное». */
export function useToggleReportFavorite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, isFavorite }: { id: string; isFavorite: boolean }) =>
      toggleReportFavorite(id, isFavorite),
    onSuccess: (_res, { id }) => {
      void qc.invalidateQueries({ queryKey: reportKeys.detail(id) });
      void qc.invalidateQueries({ queryKey: reportKeys.trees() });
    },
  });
}
