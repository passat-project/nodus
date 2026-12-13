import { z } from 'zod';

/**
 * Доменные события модуля «Отчёты» (#1466, эпик #40, I9).
 * Маршрутизируются в `apps/gateway/src/route-envelope.ts` адресно по `audience`
 * (или в `presence` только при `realtimeBroadcast: true` для общедоступных отчётов).
 */
export const REPORT_EVENTS = {
  UPDATED: 'report.updated',
  DELETED: 'report.deleted',
  FOLDER_CHANGED: 'report.folder_changed',
  ACCESS_CHANGED: 'report.access_changed',
} as const;

export type ReportEventType = (typeof REPORT_EVENTS)[keyof typeof REPORT_EVENTS];

/** События отчётов, доставляемые клиентам через WS-gateway. */
export const REPORT_AUDIENCE_EVENTS: readonly string[] = [
  REPORT_EVENTS.UPDATED,
  REPORT_EVENTS.DELETED,
  REPORT_EVENTS.FOLDER_CHANGED,
  REPORT_EVENTS.ACCESS_CHANGED,
];

/** Payload событий обновления/удаления отчёта. */
export const reportUpdatedPayloadSchema = z.object({
  reportId: z.uuid(),
  section: z.enum(['shared', 'personal', 'templates', 'project']),
  projectId: z.uuid().nullable().optional(),
  revision: z.number().int().min(0).optional(),
  audience: z.array(z.uuid()).optional(),
  realtimeBroadcast: z.literal(true).optional(),
});
export type ReportUpdatedPayload = z.infer<typeof reportUpdatedPayloadSchema>;

/** Payload события изменения доступа (шаринга) к отчёту. */
export const reportAccessChangedPayloadSchema = z.object({
  reportId: z.uuid(),
  section: z.enum(['shared', 'personal', 'templates', 'project']),
  audience: z.array(z.uuid()).optional(),
  realtimeBroadcast: z.literal(true).optional(),
});
export type ReportAccessChangedPayload = z.infer<typeof reportAccessChangedPayloadSchema>;

/** Payload события изменения дерева папок отчётов. */
export const reportFolderChangedPayloadSchema = z.object({
  section: z.enum(['shared', 'personal', 'templates']),
  folderId: z.uuid(),
  audience: z.array(z.uuid()).optional(),
  realtimeBroadcast: z.literal(true).optional(),
});
export type ReportFolderChangedPayload = z.infer<typeof reportFolderChangedPayloadSchema>;
