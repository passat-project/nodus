import { z } from 'zod';

import { automationViaSchema } from '../workflows/workflow-steps.schemas.js';

/**
 * Каталог доменных событий модуля `registries` (#636, I9).
 * Каталожные события (`created`/`updated`/`archived`) рассылаются всем;
 * события строк (`row_*`) несут контекст и `via` для правил #448 (защита от каскада).
 */
export const REGISTRY_EVENTS = {
  CREATED: 'registry.created',
  UPDATED: 'registry.updated',
  ARCHIVED: 'registry.archived',
  ROW_CREATED: 'registry.row_created',
  ROW_UPDATED: 'registry.row_updated',
  ROW_VOIDED: 'registry.row_voided',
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
  })
  .strict();
export type RegistryRowCreatedEventPayload = z.infer<typeof registryRowCreatedEventPayloadSchema>;

/** Payload обновления колонок строки реестра. */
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
  })
  .strict();
export type RegistryRowUpdatedEventPayload = z.infer<typeof registryRowUpdatedEventPayloadSchema>;

/** Payload аннулирования строки реестра с причиной. */
export const registryRowVoidedEventPayloadSchema = z
  .object({
    registryId: z.uuid(),
    rowId: z.uuid(),
    projectId: z.uuid().nullable(),
    nodeId: z.uuid().nullable(),
    taskId: z.uuid().nullable(),
    letterId: z.uuid().nullable(),
    reason: z.string(),
    via: automationViaSchema.optional(),
  })
  .strict();
export type RegistryRowVoidedEventPayload = z.infer<typeof registryRowVoidedEventPayloadSchema>;
