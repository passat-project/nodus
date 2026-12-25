import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  ArchiveResourceBody,
  CreateResourceBody,
  CreateResourceTypeBody,
  Resource,
  ResourceType,
  UpdateResourceBody,
  UpdateResourceTypeBody,
} from '@nodus/contracts';

import { api } from '../api-client.js';
import { customFieldsKeys } from '../custom-fields/queries.js';
import { invalidateNow } from '../api/task-invalidate.js';
import { calendarKeys } from './calendar-keys.js';

/** Обновляет счётчики, ресурсы, брони и очередь заявок при изменении типа ресурса без ожидания WS. */
function settleResourceTypeCaches(qc: ReturnType<typeof useQueryClient>) {
  void invalidateNow(qc, calendarKeys.typesRoot());
  void invalidateNow(qc, calendarKeys.resourcesRoot());
  void invalidateNow(qc, calendarKeys.bookingsRoot());
  void invalidateNow(qc, calendarKeys.bookingDetailRoot());
  void invalidateNow(qc, calendarKeys.availabilityRoot());
  settleApprovalCounters(qc);
}
/** Обновляет счётчики и очередь заявок при изменении типов/ресурсов без ожидания WS (#1495). */
function settleApprovalCounters(qc: ReturnType<typeof useQueryClient>) {
  void invalidateNow(qc, calendarKeys.counters());
  void invalidateNow(qc, calendarKeys.approvalRequestsRoot());
}

/** Создание типа ресурса (`POST /resources/types`). */
export function useCreateResourceType() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateResourceTypeBody) =>
      api<ResourceType>('/resources/types', { method: 'POST', body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: calendarKeys.typesRoot() });
      settleApprovalCounters(qc);
    },
  });
}

/** Обновление типа ресурса (`PATCH /resources/types/:id`) с оптимистичным откатом (I4). */
export function useUpdateResourceType() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateResourceTypeBody }) =>
      api<ResourceType>(`/resources/types/${id}`, { method: 'PATCH', body: patch }),
    onMutate: async ({ id, patch }) => {
      await qc.cancelQueries({ queryKey: calendarKeys.typesRoot() });
      const prev = qc.getQueriesData<ResourceType[]>({ queryKey: calendarKeys.typesRoot() });
      qc.setQueriesData<ResourceType[]>({ queryKey: calendarKeys.typesRoot() }, (items) =>
        items?.map((item) =>
          item.id === id
            ? {
                ...item,
                ...patch,
                access: patch.access ?? item.access,
                form: patch.form ?? item.form,
              }
            : item,
        ),
      );
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (!ctx) return;
      for (const [key, data] of ctx.prev) qc.setQueryData(key, data);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: customFieldsKeys.all });
      settleResourceTypeCaches(qc);
    },
  });
}

/** Архивация типа ресурса (`POST /resources/types/:id/archive`). */
export function useArchiveResourceType() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<ResourceType>(`/resources/types/${id}/archive`, { method: 'POST', body: {} }),
    onSettled: () => {
      settleResourceTypeCaches(qc);
    },
  });
}

/** Восстановление типа ресурса из архива (`POST /resources/types/:id/restore`). */
export function useRestoreResourceType() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<ResourceType>(`/resources/types/${id}/restore`, { method: 'POST', body: {} }),
    onSettled: () => {
      settleResourceTypeCaches(qc);
    },
  });
}

/** Создание ресурса компании (`POST /resources`). */
export function useCreateResource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateResourceBody) => api<Resource>('/resources', { method: 'POST', body }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: calendarKeys.resourcesRoot() });
      void qc.invalidateQueries({ queryKey: calendarKeys.typesRoot() });
      void qc.invalidateQueries({ queryKey: calendarKeys.availabilityRoot() });
      settleApprovalCounters(qc);
    },
  });
}

/** Редактирование ресурса (`PATCH /resources/:id`) с оптимистичным обновлением (I4). */
export function useUpdateResource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateResourceBody }) =>
      api<Resource>(`/resources/${id}`, { method: 'PATCH', body: patch }),
    onMutate: async ({ id, patch }) => {
      await qc.cancelQueries({ queryKey: calendarKeys.resourcesRoot() });
      const prev = qc.getQueriesData<Resource[]>({ queryKey: calendarKeys.resourcesRoot() });
      qc.setQueriesData<Resource[]>({ queryKey: calendarKeys.resourcesRoot() }, (items) =>
        items?.map((item) => (item.id === id ? { ...item, ...patch } : item)),
      );
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (!ctx) return;
      for (const [key, data] of ctx.prev) qc.setQueryData(key, data);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: calendarKeys.resourcesRoot() });
      void qc.invalidateQueries({ queryKey: calendarKeys.bookingsRoot() });
      void qc.invalidateQueries({ queryKey: calendarKeys.bookingDetailRoot() });
      void qc.invalidateQueries({ queryKey: calendarKeys.availabilityRoot() });
      settleApprovalCounters(qc);
    },
  });
}

/** Архивация ресурса (`POST /resources/:id/archive`). */
export function useArchiveResource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body?: ArchiveResourceBody }) =>
      api<Resource>(`/resources/${id}/archive`, { method: 'POST', body: body ?? {} }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: calendarKeys.resourcesRoot() });
      void qc.invalidateQueries({ queryKey: calendarKeys.bookingsRoot() });
      void qc.invalidateQueries({ queryKey: calendarKeys.bookingDetailRoot() });
      void qc.invalidateQueries({ queryKey: calendarKeys.typesRoot() });
      void qc.invalidateQueries({ queryKey: calendarKeys.availabilityRoot() });
      settleApprovalCounters(qc);
    },
  });
}
