import {
  ui,
  type SearchHit,
  type SearchProjectNodeHit,
  type SearchReason,
  type SearchSourceType,
} from '@nodus/contracts';

import type { KbSpaceSearchMeta } from '../../core/ports/kb-visibility.port.js';
import type { ChatConversationRef } from '../chat/membership-reader.port.js';
import type { SearchResultRow } from './search.repository.js';
import { resolveMatchSourceAndMeta } from './search-rrf.js';
import { snippetAround } from './search-text.js';

/** Разрешённые имена и подписи для строк выдачи (#952 Р9). */
export interface SearchHitContext {
  actorId: string;
  query: string;
  projectNames: ReadonlyMap<string, string>;
  counterpartyNames: ReadonlyMap<string, string>;
  authorNames: ReadonlyMap<string, string>;
  conversations: ReadonlyMap<string, ChatConversationRef>;
  /** Номер задачи по id — из своей проекции (подпись «чат задачи ПП-123»). */
  taskNumbers: ReadonlyMap<string, number>;
  /** Рег. номер письма по id — из своей проекции. */
  letterNumbers: ReadonlyMap<string, string>;
  /** Метаданные баз знаний по id (#1208). */
  kbSpaces?: ReadonlyMap<string, KbSpaceSearchMeta>;
}

const str = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;
const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/**
 * Причины попадания в порядке контракта (#952): title, body, number,
 * counterparty, recent, participant. `participant` — только у задачи/письма,
 * где актор в `participant_ids` (participantBoost применён).
 */
export function hitReasons(row: SearchResultRow, actorId: string): SearchReason[] {
  const reasons: SearchReason[] = [];
  if (row.title_hit) reasons.push('title');
  if (row.body_hit) reasons.push('body');
  if (row.number_hit) reasons.push('number');
  if (row.cp_leg) reasons.push('counterparty');
  if (row.recent_hit) reasons.push('recent');
  if (
    (row.source_type === 'task' || row.source_type === 'letter') &&
    row.participant_ids.includes(actorId)
  ) {
    reasons.push('participant');
  }
  return reasons;
}

/** Сниппет: ts_headline при матче в теле (маркеры уже в тексте), иначе окно
 *  вокруг совпадения — для exact/trigram-ног (#952 Р8). */
export function hitSnippet(row: SearchResultRow, query: string): string {
  const headline = row.body_headline.trim();
  if (headline !== '') return headline;
  return snippetAround(row.body, query);
}

/**
 * Находит первый совпавший безопасный кастомный атрибут в `row.payload.attrs`,
 * если запрос не совпал в заголовке сущности (#1395).
 */
export function findMatchedAttr(
  row: Pick<SearchResultRow, 'title' | 'payload'>,
  query: string,
): { label: string; value: string } | null {
  const trimmed = query.trim();
  if (trimmed.length < 2) return null;
  const rawAttrs = row.payload['attrs'];
  if (!Array.isArray(rawAttrs) || rawAttrs.length === 0) return null;

  const qLower = trimmed.toLowerCase();
  if (row.title.toLowerCase().includes(qLower)) return null;

  const tokens = qLower.split(/\s+/u).filter((token) => token.length >= 2);
  let fallbackMatch: { label: string; value: string } | null = null;

  for (const item of rawAttrs) {
    if (!item || typeof item !== 'object') continue;
    const label = (item as { label?: unknown }).label;
    const value = (item as { value?: unknown }).value;
    if (typeof label !== 'string' || typeof value !== 'string') continue;
    const valLower = value.toLowerCase();
    if (valLower.includes(qLower)) {
      return { label, value };
    }
    if (!fallbackMatch && tokens.length > 1 && tokens.some((token) => valLower.includes(token))) {
      fallbackMatch = { label, value };
    }
  }
  return fallbackMatch;
}

/** Подпись беседы сообщения: «чат задачи ПП-123» / «чат письма Вх-…» / название. */
function conversationLabel(
  conversation: ChatConversationRef | undefined,
  ctx: SearchHitContext,
): string {
  if (!conversation) return ui.search.types.message;
  if (conversation.type === 'task') {
    const number = conversation.taskId ? ctx.taskNumbers.get(conversation.taskId) : undefined;
    return number ? `${ui.search.messageInTaskChat} ПП-${number}` : ui.search.messageInTaskChat;
  }
  if (conversation.type === 'letter') {
    const regNumber = conversation.letterId
      ? ctx.letterNumbers.get(conversation.letterId)
      : undefined;
    return regNumber
      ? `${ui.search.messageInLetterChat} ${regNumber}`
      : ui.search.messageInLetterChat;
  }
  return conversation.title ?? ui.search.types.message;
}

/**
 * Строка SQL → `SearchHit` (дискриминированный union контракта). Чистая
 * функция: имена/подписи приходят разрешёнными в контексте, дата — дата
 * СОЗДАНИЯ источника (не правки).
 */
export function toSearchHit(row: SearchResultRow, ctx: SearchHitContext): SearchHit {
  const derived =
    row.match_source !== undefined
      ? { matchSource: row.match_source, matchMeta: row.match_meta }
      : resolveMatchSourceAndMeta(row);
  const matchedAttr = findMatchedAttr(row, ctx.query);
  const base = {
    id: row.source_id,
    title: row.title,
    snippet: hitSnippet(row, ctx.query),
    score: row.score_int / 100000,
    ...(row.relevance_score !== undefined ? { relevanceScore: row.relevance_score } : {}),
    ...(derived.matchSource ? { matchSource: derived.matchSource } : {}),
    ...(derived.matchMeta ? { matchMeta: derived.matchMeta } : {}),
    ...(matchedAttr ? { matchedAttr } : {}),
    match:
      row.exact_leg || row.fts_leg || row.relevance_score !== undefined
        ? ('exact' as const)
        : ('similar' as const),
    reasons: hitReasons(row, ctx.actorId),
    sourceCreatedAt: row.source_created_at.toISOString(),
  } satisfies Pick<
    SearchHit,
    | 'id'
    | 'title'
    | 'snippet'
    | 'score'
    | 'relevanceScore'
    | 'matchSource'
    | 'matchMeta'
    | 'matchedAttr'
    | 'match'
    | 'reasons'
    | 'sourceCreatedAt'
  >;

  switch (row.source_type as SearchSourceType) {
    case 'task': {
      const projectId = str(row.payload['projectId']);
      return {
        ...base,
        type: 'task',
        meta: {
          number: num(row.payload['number']),
          projectId,
          projectName: projectId ? (ctx.projectNames.get(projectId) ?? null) : null,
          deadline: str(row.payload['deadline']),
        },
      };
    }
    case 'letter': {
      const counterpartyId = str(row.payload['counterpartyId']);
      return {
        ...base,
        type: 'letter',
        meta: {
          regNumber: str(row.payload['regNumber']),
          counterpartyId,
          counterpartyName: counterpartyId
            ? (ctx.counterpartyNames.get(counterpartyId) ?? null)
            : null,
          direction: row.payload['direction'] === 'outgoing' ? 'outgoing' : 'incoming',
        },
      };
    }
    case 'message': {
      const conversationId = str(row.payload['conversationId']) ?? '';
      const conversation = ctx.conversations.get(conversationId);
      const taskNumber = conversation?.taskId
        ? (ctx.taskNumbers.get(conversation.taskId) ?? null)
        : null;
      const regNumber = conversation?.letterId
        ? (ctx.letterNumbers.get(conversation.letterId) ?? null)
        : null;
      const authorName = row.author_id ? (ctx.authorNames.get(row.author_id) ?? null) : null;
      // В чанках эпизодов чата реплика начинается с «Фамилия И.: …», а UI уже выводит `authorName · snippet`;
      // снимаем дубль устойчиво к маркерам подсветки `\u0001`/`\u0002` внутри имени автора (#1269).
      const snippet = stripHighlightedAuthorPrefix(base.snippet, authorName);
      return {
        ...base,
        snippet,
        type: 'message',
        meta: {
          conversationId: conversationId as string,
          conversationType: conversation?.type ?? 'group',
          conversationLabel: conversationLabel(conversation, ctx),
          taskNumber,
          regNumber,
          messageId: row.source_id,
          seq: num(row.payload['seq']) ?? 1,
          threadRootId: str(row.payload['threadRootId']),
          authorId: row.author_id,
          authorName,
          createdAt: row.source_created_at.toISOString(),
        },
      };
    }
    case 'project':
      return {
        ...base,
        type: 'project',
        meta: {
          code: str(row.payload['code']),
          status: str(row.payload['status']) ?? 'active',
        },
      };
    case 'project_node': {
      const projectId = str(row.payload['projectId']) ?? '';
      return {
        ...base,
        type: 'project_node',
        meta: {
          projectId,
          projectName: projectId ? (ctx.projectNames.get(projectId) ?? null) : null,
          code: str(row.payload['code']),
          kindName: str(row.payload['kindName']),
          kindIcon: str(row.payload['kindIcon']) as SearchProjectNodeHit['meta']['kindIcon'],
          kindColor: str(row.payload['kindColor']) as SearchProjectNodeHit['meta']['kindColor'],
        },
      };
    }
    case 'employee':
      return {
        ...base,
        type: 'employee',
        meta: {
          positionName: str(row.payload['positionName']),
          departmentName: str(row.payload['departmentName']),
          email: str(row.payload['email']),
        },
      };
    case 'kb_page': {
      const spaceId = str(row.payload['spaceId']) ?? '';
      const space = ctx.kbSpaces?.get(spaceId);
      const rawKind =
        space?.kind ?? (row.payload['spaceKind'] === 'project' ? 'project' : 'corporate');
      return {
        ...base,
        type: 'kb_page',
        meta: {
          spaceId,
          spaceName: space?.name ?? ui.search.types.kb_page,
          spaceKind: rawKind,
          projectId: space?.projectId ?? str(row.payload['projectId']),
          pathLabel: str(row.payload['pathLabel']) ?? '',
        },
      };
    }
  }
}

/**
 * Снимает ведущий префикс `${authorName}: ` в сниппете эпизода чата устойчиво к маркерам
 * подсветки `\u0001`/`\u0002`, которые `snippetAround` мог расставить внутри имени автора (#1269).
 * Если маркер `\u0001` открылся внутри имени и тянется в тело реплики, восстанавливает `\u0001`.
 */
export function stripHighlightedAuthorPrefix(snippet: string, authorName: string | null): string {
  const cleanAuthor = authorName?.trim() ?? '';
  if (!cleanAuthor || snippet.length === 0) return snippet;
  const expected = `${cleanAuthor}: `;
  let pos = 0;
  let expIdx = 0;
  let inMark = false;
  while (pos < snippet.length && expIdx < expected.length) {
    const ch = snippet[pos]!;
    if (ch === '\u0001') {
      inMark = true;
      pos += 1;
      continue;
    }
    if (ch === '\u0002') {
      inMark = false;
      pos += 1;
      continue;
    }
    if (ch !== expected[expIdx]) return snippet;
    pos += 1;
    expIdx += 1;
  }
  if (expIdx < expected.length) return snippet;
  // Пропускаем закрывающий маркер `\u0002`, если он оказался сразу после `authorName: `.
  while (pos < snippet.length && snippet[pos] === '\u0002') {
    inMark = false;
    pos += 1;
  }
  const rest = snippet.slice(pos);
  return inMark && rest.length > 0 ? `\u0001${rest}` : rest;
}
