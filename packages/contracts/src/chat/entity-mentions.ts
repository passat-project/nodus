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

/** Длина канонического UUID в текстовом представлении (`8-4-4-4-12`). */
const UUID_LENGTH = 36;

/** Символы хвостовой пунктуации, обрезаемые с конца URL при извлечении `?cards=` (W16-34). */
const TRAILING_URL_PUNCT = new Set(['.', ',', ';', ':', '!', '?', ')', ']', '}', "'", '>', '"']);

/** Проверяет, является ли код символа шестнадцатеричной цифрой ASCII (`0-9`, `a-f`, `A-F`). */
function isAsciiHex(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
}

/** Проверяет, является ли код символа допустимым для вида сущности (`a-z`, `_`). */
function isKindChar(code: number): boolean {
  return (code >= 97 && code <= 122) || code === 95;
}

/** Проверяет, находится ли на позиции `start` валидный 36-символьный UUID без regex-бэктрекинга. */
function isUuidAt(text: string, start: number): boolean {
  if (start + UUID_LENGTH > text.length) return false;
  for (let i = 0; i < UUID_LENGTH; i += 1) {
    const code = text.charCodeAt(start + i);
    if (i === 8 || i === 13 || i === 18 || i === 23) {
      if (code !== 45 /* '-' */) return false;
    } else if (!isAsciiHex(code)) {
      return false;
    }
  }
  return true;
}

/** Линейно срезает хвостовую пунктуацию с конца URL (`O(N)` вместо бэктрекингового regex, W16-34). */
function stripTrailingUrlPunct(raw: string): string {
  let end = raw.length;
  while (end > 0 && TRAILING_URL_PUNCT.has(raw[end - 1]!)) {
    end -= 1;
  }
  return end === raw.length ? raw : raw.slice(0, end);
}

/** Проверяет, является ли код символа пробельным (`\s`). */
function isWhitespaceChar(ch: string): boolean {
  return /\s/.test(ch);
}

/** Линейно извлекает пары `<kind>:<uuid>` из значения параметра `cards=...` без regex-бэктрекинга. */
function extractCardsPairs(
  cards: string,
  push: (rawKind: string, rawId: string) => boolean,
): boolean {
  let pos = 0;
  while (pos < cards.length) {
    const colon = cards.indexOf(':', pos);
    if (colon === -1) break;
    if (isUuidAt(cards, colon + 1)) {
      let kindStart = colon;
      while (kindStart > 0 && isKindChar(cards.charCodeAt(kindStart - 1))) {
        kindStart -= 1;
      }
      if (kindStart < colon) {
        const rawKind = cards.slice(kindStart, colon);
        const rawId = cards.slice(colon + 1, colon + 1 + UUID_LENGTH);
        if (push(rawKind, rawId)) return true;
        pos = colon + 1 + UUID_LENGTH;
        continue;
      }
    }
    pos = colon + 1;
  }
  return false;
}

/**
 * Извлекает уникальные упоминания сущностей (`task | letter | project | project_node`)
 * из текста сообщения за линейное время `O(N)` (W16-34): игнорирует блоки кода
 * (`stripCodeFromMarkdown`), распознаёт канонический URI `portal://<kind>/<uuid>` и веб
 * deep-link `?cards=<kind>:<uuid>,...`, сохраняет порядок первого появления и ограничивает
 * список капом `maxPerMessage` (50).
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

  // Монотонные курсоры всех маркеров + кэш конца текущего непробельного токена:
  // гарантирует строго линейное O(N) время и O(1) доп. аллокаций на любых комбинациях
  // `http://`, `https://`, `portal://` и `cards=` (W16-34).
  let pos = 0;
  let nextPortal = cleanText.indexOf('portal://', 0);
  let nextHttpPlain = cleanText.indexOf('http://', 0);
  let nextHttps = cleanText.indexOf('https://', 0);
  let nextCards = cleanText.indexOf('cards=', 0);
  let cachedTokenEnd = -1;

  while (pos < cleanText.length) {
    if (nextPortal !== -1 && nextPortal < pos) nextPortal = cleanText.indexOf('portal://', pos);
    if (nextHttpPlain !== -1 && nextHttpPlain < pos)
      nextHttpPlain = cleanText.indexOf('http://', pos);
    if (nextHttps !== -1 && nextHttps < pos) nextHttps = cleanText.indexOf('https://', pos);
    const nextHttp =
      nextHttpPlain === -1
        ? nextHttps
        : nextHttps === -1
          ? nextHttpPlain
          : Math.min(nextHttpPlain, nextHttps);

    if (nextPortal === -1 && nextHttp === -1) break;

    const takePortal = nextPortal !== -1 && (nextHttp === -1 || nextPortal < nextHttp);
    if (takePortal) {
      const kindStart = nextPortal + 'portal://'.length;
      let kindEnd = kindStart;
      while (kindEnd < cleanText.length && isKindChar(cleanText.charCodeAt(kindEnd))) {
        kindEnd += 1;
      }
      if (
        kindEnd > kindStart &&
        cleanText.charCodeAt(kindEnd) === 47 /* '/' */ &&
        isUuidAt(cleanText, kindEnd + 1)
      ) {
        const rawKind = cleanText.slice(kindStart, kindEnd);
        const rawId = cleanText.slice(kindEnd + 1, kindEnd + 1 + UUID_LENGTH);
        if (push(rawKind, rawId)) return result;
        pos = kindEnd + 1 + UUID_LENGTH;
      } else {
        pos = kindStart;
      }
      continue;
    }

    // Границу непробельного URL-токена сканируем не чаще одного раза на непрерывный фрагмент.
    if (cachedTokenEnd <= nextHttp) {
      let end = nextHttp;
      while (end < cleanText.length && !isWhitespaceChar(cleanText[end]!)) {
        end += 1;
      }
      cachedTokenEnd = end;
    }
    const tokenEnd = cachedTokenEnd;
    if (nextCards !== -1 && nextCards < nextHttp) {
      nextCards = cleanText.indexOf('cards=', nextHttp);
    }
    if (nextCards !== -1 && nextCards < tokenEnd) {
      const cleanRaw = stripTrailingUrlPunct(cleanText.slice(nextHttp, tokenEnd));
      const cleanCardsIdx = cleanRaw.indexOf('cards=');
      if (cleanCardsIdx !== -1) {
        if (extractCardsPairs(cleanRaw.slice(cleanCardsIdx + 'cards='.length), push)) {
          return result;
        }
      }
      pos = tokenEnd;
      continue;
    }
    // Если внутри URL без `cards=` встретился `portal://`, передаём управление ему.
    pos = nextPortal !== -1 && nextPortal < tokenEnd ? nextPortal : tokenEnd;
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
