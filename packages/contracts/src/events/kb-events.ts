import { z } from 'zod';

/**
 * Каталог доменных событий модуля «База знаний» (#1208, I9, ADR-0058).
 *
 * Все события пишутся в transactional outbox в той же транзакции, что и
 * мутация БД; основной потребитель Фазы 1 — индексатор `SearchIndexKbHandler`
 * (модуль `search`), в Фазе 2 (#1209) к тем же событиям подключается RAG.
 */
export const KB_EVENTS = {
  SPACE_CREATED: 'kb.space.created',
  SPACE_UPDATED: 'kb.space.updated',
  SPACE_ACCESS_CHANGED: 'kb.space.access_changed',
  SPACE_ARCHIVED: 'kb.space.archived',
  SPACE_RESTORED: 'kb.space.restored',
  SPACE_LINKED: 'kb.space.linked',
  SPACE_UNLINKED: 'kb.space.unlinked',
  PAGE_CREATED: 'kb.page.created',
  PAGE_UPDATED: 'kb.page.updated',
  PAGE_PUBLISHED: 'kb.page.published',
  PAGE_MOVED: 'kb.page.moved',
  PAGE_ARCHIVED: 'kb.page.archived',
  PAGE_RESTORED: 'kb.page.restored',
  PAGE_DELETED: 'kb.page.deleted',
} as const;

export type KbEventType = (typeof KB_EVENTS)[keyof typeof KB_EVENTS];

/** Payload событий уровня базы знаний. */
export const kbSpaceEventPayloadSchema = z.object({
  spaceId: z.uuid(),
  projectId: z.uuid().nullable().optional(),
});
export type KbSpaceEventPayload = z.infer<typeof kbSpaceEventPayloadSchema>;

/** Payload событий уровня страницы/папки (поддерживает пакет `affectedPageIds` для поддерева). */
export const kbPageEventPayloadSchema = z.object({
  pageId: z.uuid(),
  spaceId: z.uuid(),
  /** ID всех затронутых страниц (например, при переносе, переименовании или архивации папки). */
  affectedPageIds: z.array(z.uuid()).optional(),
});
export type KbPageEventPayload = z.infer<typeof kbPageEventPayloadSchema>;
