import { z } from 'zod';

import { userRefSchema } from '../directory/user-ref.schema.js';
import { cursorQuerySchema } from '../pagination/paginated.schema.js';
import { stripCodeFromMarkdown } from '../rich-text/rich-text-plain.js';
import { conversationTypeSchema } from './chat.schemas.js';

/**
 * Канон прямых упоминаний сущностей в сообщениях чата и серверных
 * «Обратных ссылок» (#1395): единый парсер токенов `portal://<kind>/<uuid>`
 * и веб-ссылок `?cards=<kind>:<uuid>` для фронта и бэкенда, а также контракты
 * API списка и счётчика обратных ссылок.
 */

/** Строгий шаблон UUID сущностей портала (единый канон для парсинга недоверенного текста). */
export const ENTITY_UUID_PATTERN =
  '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

/** Поддерживаемые виды сущностей для упоминаний (`++`/`@@`, окно скрепки) и обратных ссылок. */
export const ENTITY_MENTION_KINDS = ['task', 'letter', 'project', 'project_node'] as const;

export const entityMentionKindSchema = z.enum(ENTITY_MENTION_KINDS);
export type EntityMentionKind = z.infer<typeof entityMentionKindSchema>;

const ENTITY_MENTION_KIND_SET: ReadonlySet<string> = new Set(ENTITY_MENTION_KINDS);

/** Источник ребра обратной ссылки: ручной ввод/вставка или будущий ИИ-«садовник» (И-044). */
export const ENTITY_MENTION_SOURCES = ['manual', 'ai_suggested'] as const;

export const entityMentionSourceSchema = z.enum(ENTITY_MENTION_SOURCES);
export type EntityMentionSource = z.infer<typeof entityMentionSourceSchema>;

/** Лимиты упоминаний и обратных ссылок (#1395). */
export const ENTITY_MENTION_LIMITS = {
  /** Максимум уникальных упоминаний сущностей, индексируемых из одного сообщения. */
  maxPerMessage: 50,
  /** Максимальная длина текстового сниппета обратной ссылки. */
  snippetLength: 240,
  /** Размер страницы списка обратных ссылок по умолчанию. */
  defaultLimit: 30,
  /** Жёсткий потолок размера страницы списка обратных ссылок. */
  maxLimit: 50,
} as const;

/** Извлечённая из текста сообщения пара `(entityKind, entityId)`. */
export interface ExtractedEntityMention {
  entityKind: EntityMentionKind;
  entityId: string;
}

const PORTAL_OR_CARDS_RE = new RegExp(
  `portal://([a-z_]+)/(${ENTITY_UUID_PATTERN})|https?://\\S*cards=\\S*`,
  'g',
);
const CARDS_PAIR_RE = new RegExp(`([a-z_]+):(${ENTITY_UUID_PATTERN})`, 'g');
const TRAILING_PUNCT_RE = /[.,;:!?)\]}'>"]+$/;

/**
 * Извлекает уникальные упоминания сущностей (`task | letter | project | project_node`)
 * из текста сообщения: игнорирует блоки кода (`stripCodeFromMarkdown`), распознаёт
 * канонический URI `portal://<kind>/<uuid>` и веб deep-link `?cards=<kind>:<uuid>,...`,
 * сохраняет порядок первого появления и ограничивает список капом `maxPerMessage` (50).
 */
export function extractEntityMentions(text: string): ExtractedEntityMention[] {
  if (!text || (!text.includes('portal://') && !text.includes('cards='))) {
    return [];
  }
  const cleanText = stripCodeFromMarkdown(text);
  if (!cleanText.includes('portal://') && !cleanText.includes('cards=')) {
    return [];
  }

  const result: ExtractedEntityMention[] = [];
  const seen = new Set<string>();

  /** Добавляет пару, если вид поддерживается и пара ещё не встречалась. */
  const push = (rawKind: string, rawId: string): boolean => {
    if (!ENTITY_MENTION_KIND_SET.has(rawKind)) return false;
    const entityKind = rawKind as EntityMentionKind;
    const entityId = rawId.toLowerCase();
    const key = `${entityKind}:${entityId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    result.push({ entityKind, entityId });
    return result.length >= ENTITY_MENTION_LIMITS.maxPerMessage;
  };

  for (const match of cleanText.matchAll(PORTAL_OR_CARDS_RE)) {
    const [matched, portalKind, portalId] = match;
    if (portalKind && portalId) {
      if (push(portalKind, portalId)) return result;
      continue;
    }
    const cleanRaw = matched.replace(TRAILING_PUNCT_RE, '');
    const cardsIdx = cleanRaw.indexOf('cards=');
    if (cardsIdx === -1) continue;
    const cards = cleanRaw.slice(cardsIdx + 'cards='.length);
    for (const pair of cards.matchAll(CARDS_PAIR_RE)) {
      const pairKind = pair[1];
      const pairId = pair[2];
      if (pairKind && pairId && push(pairKind, pairId)) {
        return result;
      }
    }
  }

  return result;
}

/** Query-параметры счётчика обратных ссылок (`GET /api/v1/chat/backlinks/count`). */
export const backlinksCountQuerySchema = z.object({
  entityKind: entityMentionKindSchema,
  entityId: z.uuid(),
});
export type BacklinksCountQuery = z.infer<typeof backlinksCountQuerySchema>;

/** Query-параметры курсорного списка обратных ссылок (`GET /api/v1/chat/backlinks`). */
export const listBacklinksQuerySchema = cursorQuerySchema.extend({
  entityKind: entityMentionKindSchema,
  entityId: z.uuid(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(ENTITY_MENTION_LIMITS.maxLimit)
    .default(ENTITY_MENTION_LIMITS.defaultLimit),
});
export type ListBacklinksQuery = z.infer<typeof listBacklinksQuerySchema>;

/** Ответ счётчика видимых обратных ссылок сущности. */
export const backlinksCountSchema = z.object({
  count: z.number().int().min(0),
});
export type BacklinksCount = z.infer<typeof backlinksCountSchema>;

/** Элемент списка «Обратные ссылки» в правой панели сущности (#1395). */
export const entityBacklinkItemSchema = z.object({
  id: z.uuid(),
  messageId: z.uuid(),
  conversationId: z.uuid(),
  conversationType: conversationTypeSchema,
  conversationTitle: z.string(),
  /** Имя проекта исходной беседы (для проектных чатов/каналов/папок/задач), если есть. */
  projectName: z.string().nullable(),
  /** Идентификатор корневого сообщения треда (если упоминание внутри треда канала). */
  threadRootId: z.uuid().nullable(),
  author: userRefSchema,
  /** Очищенный от Markdown-разметки фрагмент текста сообщения (до 240 симв., с сохранением токенов сущностей). */
  snippet: z.string(),
  source: entityMentionSourceSchema,
  createdAt: z.iso.datetime(),
});
export type EntityBacklinkItem = z.infer<typeof entityBacklinkItemSchema>;

/** Страница списка обратных ссылок с keyset-курсором. */
export const backlinksPageSchema = z.object({
  items: z.array(entityBacklinkItemSchema),
  nextCursor: z.string().nullable(),
});
export type BacklinksPage = z.infer<typeof backlinksPageSchema>;
