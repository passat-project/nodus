import { z } from 'zod';

import { automationViaSchema } from '../workflows/workflow-steps.schemas.js';

/**
 * Каталог доменных событий модуля `registries` (#636, I9).
 * Каталожные события (`created`/`updated`/`archived`) рассылаются всем;
 * события строк (`row_created`/`row_updated`/`row_deleted`) несут контекст и `via`
 * для триггеров правил #448 и защиты от каскада.
 */
export const REGISTRY_EVENTS = {
  CREATED: 'registry.created',
  UPDATED: 'registry.updated',
  ARCHIVED: 'registry.archived',
  ROW_CREATED: 'registry.row_created',
  ROW_UPDATED: 'registry.row_updated',
  ROW_DELETED: 'registry.row_deleted',
  ROW_ANNULLED: 'registry.row_annulled',
} as const;

export type RegistryEventType = (typeof REGISTRY_EVENTS)[keyof typeof REGISTRY_EVENTS];

/** Payload каталожного изменения реестра (создание/правка/архивация). */
export const registryChangedEventPayloadSchema = z
  .object({
    registryId: z.uuid(),
    fields: z.array(z.string()).optional(),
  })
  .strict();
export type RegistryChangedEventPayload = z.infer<typeof registryChangedEventPayloadSchema>;

/** Маршрутные поля рассылки события строки реестра (выставляются `emitRegistryRowEvent`). */
const registryRowRoutingFields = {
  audience: z.array(z.uuid()).optional(),
  realtimeBroadcast: z.literal(true).optional(),
} as const;

/** Payload создания строки реестра (триггер правил #448). */
export const registryRowCreatedEventPayloadSchema = z
  .object({
    registryId: z.uuid(),
    rowId: z.uuid(),
    projectId: z.uuid().nullable(),
    nodeId: z.uuid().nullable(),
    taskId: z.uuid().nullable(),
    letterId: z.uuid().nullable(),
    via: automationViaSchema.optional(),
    ...registryRowRoutingFields,
  })
  .strict();
export type RegistryRowCreatedEventPayload = z.infer<typeof registryRowCreatedEventPayloadSchema>;

/** Payload обновления колонок строки реестра (триггер правил #448). */
export const registryRowUpdatedEventPayloadSchema = z
  .object({
    registryId: z.uuid(),
    rowId: z.uuid(),
    projectId: z.uuid().nullable(),
    nodeId: z.uuid().nullable(),
    taskId: z.uuid().nullable(),
    letterId: z.uuid().nullable(),
    fields: z.array(z.string()),
    via: automationViaSchema.optional(),
    ...registryRowRoutingFields,
  })
  .strict();
export type RegistryRowUpdatedEventPayload = z.infer<typeof registryRowUpdatedEventPayloadSchema>;

/** Payload удаления строки реестра (триггер правил #448). */
export const registryRowDeletedEventPayloadSchema = z
  .object({
    registryId: z.uuid(),
    rowId: z.uuid(),
    projectId: z.uuid().nullable(),
    nodeId: z.uuid().nullable(),
    taskId: z.uuid().nullable(),
    letterId: z.uuid().nullable(),
    via: automationViaSchema.optional(),
    ...registryRowRoutingFields,
  })
  .strict();
export type RegistryRowDeletedEventPayload = z.infer<typeof registryRowDeletedEventPayloadSchema>;

/** Payload аннулирования строки реестра (мягкое выведение из строя с причиной, #557). */
export const registryRowAnnulledEventPayloadSchema = z
  .object({
    registryId: z.uuid(),
    rowId: z.uuid(),
    projectId: z.uuid().nullable(),
    nodeId: z.uuid().nullable(),
    taskId: z.uuid().nullable(),
    letterId: z.uuid().nullable(),
    reason: z.string(),
    via: automationViaSchema.optional(),
    ...registryRowRoutingFields,
  })
  .strict();
export type RegistryRowAnnulledEventPayload = z.infer<typeof registryRowAnnulledEventPayloadSchema>;
