import type {
  MentionSuggestionsResponse,
  SearchFacets,
  SearchLetterHit,
  SearchMatch,
  SearchProjectHit,
  SearchProjectNodeHit,
  SearchReason,
  SearchRequest,
  SearchResponse,
  SearchTaskHit,
} from '@nodus/contracts';
import { SEARCH_LIMITS, SEARCH_SNIPPET_END, SEARCH_SNIPPET_START } from '@nodus/contracts';

import type { MockActor } from '../../../../shared/mocks/mock-actor.js';
import { HALF_LIFE_DAYS, mockSearchDocuments, type MockDocument } from './search-mock-corpus.js';
import { buildMockSearchHit, type ScoredMockDocument } from './search-mock-hit.js';

/**
 * Ранжирование мок-поиска (#952, P1): те же правила ответа, что у сервера,
 * — `score` 0..1, причины, «похоже на» для опечаток (цифры ±1), бусты
 * типа/свежести/участия, фильтры `types`/`projectId`/периода, сортировки,
 * курсор окна топ-100, фасеты без выбранного типа, `hint='stopwords'`.
 *
 * Это НЕ эталон серверного ранжирования (P2 — FTS + trigram + exact):
 * мок воспроизводит форму и правила, чтобы UI не переучивать после бэкенда.
 */
const STOPWORDS = new Set(
  'и в во на с со по о об для не что как это а но или из у к же ли бы за от до'.split(' '),
);

export function normalizeSearchText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const tokensOf = (raw: string): string[] => normalizeSearchText(raw).split(' ').filter(Boolean);

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const rows = Array.from({ length: a.length + 1 }, (_, i) => i);
  for (let i = 1; i <= b.length; i += 1) {
    let prev = rows[0]!;
    rows[0] = i;
    for (let j = 1; j <= a.length; j += 1) {
      const current = rows[j]!;
      rows[j] = Math.min(rows[j]! + 1, rows[j - 1]! + 1, prev + (a[j - 1] === b[i - 1] ? 0 : 1));
      prev = current;
    }
  }
  return rows[a.length]!;
}

/** «Похоже на» для опечатки в цифрах: те же разряды, отличается ровно один. */
export function digitSimilar(a: string, b: string): boolean {
  const digitsA = a.replace(/\D/g, '');
  const digitsB = b.replace(/\D/g, '');
  if (digitsA.length < 3 || digitsA.length !== digitsB.length) return false;
  let diff = 0;
  for (let i = 0; i < digitsA.length; i += 1) {
    if (digitsA[i] !== digitsB[i]) diff += 1;
  }
  return diff === 1;
}

function wordSimilar(a: string, b: string): boolean {
  // Ровно одна замена — опечатка. Идентичное слово сюда не попадает:
  // иначе частичный запрос ложно давал бы «похоже» по совпавшему слову.
  return (
    a.length >= 4 && b.length >= 4 && Math.abs(a.length - b.length) <= 1 && levenshtein(a, b) === 1
  );
}

/** Окно вокруг первого вхождения слова запроса + маркеры подсветки (те же
 *  `\u0001`/`\u0002`, что отдаёт сервер). */
export function mockSnippet(title: string, body: string, q: string): string {
  const source = body.trim() !== '' ? body : title;
  if (source === '') return '';
  const lowered = source.toLowerCase();
  const tokens = tokensOf(q).filter((token) => token.length >= 2);
  let index = -1;
  let token = '';
  for (const candidate of tokens) {
    const found = lowered.indexOf(candidate);
    if (found >= 0 && (index < 0 || found < index)) {
      index = found;
      token = candidate;
    }
  }
  if (index < 0) {
    return source.length > 160 ? `${source.slice(0, 160)}…` : source;
  }
  const start = Math.max(0, index - 60);
  const end = Math.min(source.length, index + token.length + 100);
  const before = source.slice(start, index);
  const marked = source.slice(index, index + token.length);
  const after = source.slice(index + token.length, end);
  return `${start > 0 ? '…' : ''}${before}${SEARCH_SNIPPET_START}${marked}${SEARCH_SNIPPET_END}${after}${end < source.length ? '…' : ''}`;
}

function scoreDocument(
  doc: MockDocument,
  q: string,
  tokens: string[],
  semantic: boolean,
): ScoredMockDocument | null {
  const title = normalizeSearchText(doc.title);
  const body = normalizeSearchText(doc.body);
  const keywords = normalizeSearchText(doc.keywords);
  const haystack = `${title} ${body} ${keywords}`;
  const identifiers = doc.identifiers.map(normalizeSearchText).filter(Boolean);
  const reasons = new Set<SearchReason>();
  let base = 0;
  let match: SearchMatch = 'similar';

  if (
    identifiers.some(
      (identifier) => identifier === q || (q.length >= 3 && identifier.startsWith(q)),
    )
  ) {
    base = 1;
    match = 'exact';
    reasons.add('number');
  }
  if (title.includes(q)) {
    base = Math.max(base, 0.9);
    match = 'exact';
    reasons.add('title');
  }
  if (doc.counterpartyName && normalizeSearchText(doc.counterpartyName).includes(q)) {
    base = Math.max(base, 0.8);
    reasons.add('counterparty');
  }
  if (tokens.length > 0 && tokens.every((token) => haystack.includes(token))) {
    base = Math.max(base, 0.6);
    reasons.add(body.includes(q) ? 'body' : 'title');
  }
  if (base === 0 && identifiers.some((identifier) => digitSimilar(identifier, q))) {
    base = 0.55;
    reasons.add('number');
  }
  if (base === 0) {
    const titleWords = title.split(' ').filter((word) => word.length >= 4);
    if (tokens.some((token) => titleWords.some((word) => wordSimilar(word, token)))) {
      base = 0.4;
      reasons.add('title');
    }
  }
  // В смысловом мок-режиме частичное совпадение по корням токенов (≥ 4 букв) тоже попадает в выдачу.
  if (base === 0 && semantic) {
    const stemHits = tokens.filter(
      (token) =>
        token.length >= 3 && haystack.includes(token.slice(0, Math.max(3, token.length - 2))),
    ).length;
    if (stemHits > 0) {
      base = Math.min(0.75, 0.42 + (stemHits / Math.max(1, tokens.length)) * 0.3);
      reasons.add('body');
    }
  }
  if (base === 0) return null;

  const ageDays = Math.max(0, (Date.now() - Date.parse(doc.sourceCreatedAt)) / 86_400_000);
  const halfLife = HALF_LIFE_DAYS[doc.type];
  if (halfLife !== null && ageDays < halfLife / 2) reasons.add('recent');
  return { doc, base, match, reasons: [...reasons] };
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Переводит границу периода (`YYYY-MM-DD` или ISO-datetime) в миллисекунды UTC (#1264). */
function parsePeriodBoundaryMs(raw: string, bound: 'from' | 'to'): number {
  if (DATE_ONLY_RE.test(raw)) {
    return Date.parse(bound === 'from' ? `${raw}T00:00:00.000Z` : `${raw}T23:59:59.999Z`);
  }
  return Date.parse(raw);
}

/** Проверяет попадание `sourceCreatedAt` документа в интервал `from`..`to` (дата или ISO-момент). */
function inPeriod(doc: MockDocument, request: SearchRequest): boolean {
  const docMs = Date.parse(doc.sourceCreatedAt);
  if (Number.isNaN(docMs)) return true;
  if (request.from) {
    const fromMs = parsePeriodBoundaryMs(request.from, 'from');
    if (!Number.isNaN(fromMs) && docMs < fromMs) return false;
  }
  if (request.to) {
    const toMs = parsePeriodBoundaryMs(request.to, 'to');
    if (!Number.isNaN(toMs) && docMs > toMs) return false;
  }
  return true;
}

function projectMatches(doc: MockDocument, request: SearchRequest): boolean {
  if (!request.projectId) return true;
  if (doc.type === 'message' || doc.type === 'employee') return false;
  return doc.projectId === request.projectId;
}

/** Поиск внутри открытой беседы (#956): `conversationId` сужает только
 *  строки-сообщения — у задач/писем/проектов/сотрудников беседы нет. */
function conversationMatches(doc: MockDocument, request: SearchRequest): boolean {
  if (!request.conversationId) return true;
  return doc.type === 'message' && doc.conversation?.id === request.conversationId;
}

/** Сужение поиска по конкретным Базам знаний (`spaceIds`, паритет с `restrictToKbSpaces` на сервере #1250). */
function spaceMatches(doc: MockDocument, request: SearchRequest): boolean {
  if (!request.spaceIds || request.spaceIds.length === 0) return true;
  if (doc.type !== 'kb_page') {
    return Boolean(request.types?.some((t) => t !== 'kb_page'));
  }
  return Boolean(doc.spaceId && request.spaceIds.includes(doc.spaceId));
}

/** Ответ мока: контракт `SearchResponse` (форма и правила — как у сервера). */
export function runMockSearch(request: SearchRequest, actor: MockActor): SearchResponse {
  const started = Date.now();
  const q = normalizeSearchText(request.q);
  const mode = request.mode ?? 'instant';
  const rawTokens = tokensOf(request.q);
  const tokens = rawTokens.filter((token) => !STOPWORDS.has(token));
  if (mode === 'instant' && tokens.length === 0) {
    return {
      items: [],
      nextCursor: null,
      total: 0,
      totalCapped: false,
      facets: { types: {} },
      hint: 'stopwords',
      mode,
      semanticAvailable: true,
      tookMs: Date.now() - started,
    };
  }
  const activeTokens = tokens.length > 0 ? tokens : rawTokens;

  const documents = mockSearchDocuments(actor).filter(
    (doc) =>
      inPeriod(doc, request) &&
      projectMatches(doc, request) &&
      conversationMatches(doc, request) &&
      spaceMatches(doc, request),
  );

  // Фасеты — по всем фильтрам, КРОМЕ выбранного types (чипы показывают,
  // что ещё доступно; правило сервера #952).
  const matched = documents
    .map((doc) => scoreDocument(doc, q, activeTokens, mode === 'semantic'))
    .filter((scored): scored is ScoredMockDocument => scored !== null);
  const facets: SearchFacets['types'] = {};
  for (const scored of matched) {
    const type = scored.doc.type;
    facets[type] = (facets[type] ?? 0) + 1;
  }

  const selected = request.types ?? [];
  const hits = matched
    .filter((scored) => selected.length === 0 || selected.includes(scored.doc.type))
    .map((scored) =>
      buildMockSearchHit(
        scored,
        actor,
        mockSnippet(scored.doc.title, scored.doc.body, request.q),
        mode,
        { boostProjectId: request.boostProjectId, rawQuery: request.q },
      ),
    );

  if (request.sort === 'newest') {
    hits.sort(
      (a, b) =>
        b.sourceCreatedAt.localeCompare(a.sourceCreatedAt) ||
        a.type.localeCompare(b.type) ||
        a.id.localeCompare(b.id),
    );
  } else {
    hits.sort(
      (a, b) => b.score - a.score || a.type.localeCompare(b.type) || a.id.localeCompare(b.id),
    );
  }

  const total = Math.min(hits.length, SEARCH_LIMITS.totalCap);
  const window = hits.slice(0, SEARCH_LIMITS.windowMax);
  const offset = request.cursor ? Number(request.cursor) || 0 : 0;
  const page = window.slice(offset, offset + request.limit);
  const nextOffset = offset + request.limit;
  return {
    items: page,
    nextCursor: nextOffset < window.length ? String(nextOffset) : null,
    total,
    totalCapped: hits.length > SEARCH_LIMITS.totalCap,
    facets: { types: facets },
    hint: null,
    mode,
    semanticAvailable: true,
    tookMs: Date.now() - started,
  };
}

/** Свежие подсказки для `++`/`@@` и окна «Ссылка» (`GET /api/v1/search/mention-suggestions`, #1395):
 *  до 4 видимых сущностей на каждый вид (`task`, `letter`, `project`, `project_node`),
 *  сначала объекты указанного `projectId`, затем по `sourceUpdatedAt DESC`. */
export function runMockMentionSuggestions(
  projectId: string | undefined,
  actor: MockActor,
  onlyProject = false,
): MentionSuggestionsResponse {
  const docs = mockSearchDocuments(actor);
  const pick = <T extends 'task' | 'letter' | 'project' | 'project_node'>(kind: T) =>
    docs
      .filter((d) => {
        if (d.type !== kind) return false;
        if (onlyProject && projectId) {
          return d.projectId === projectId || d.id === projectId;
        }
        return true;
      })
      .sort((a, b) => {
        const aBoost = projectId && (a.projectId === projectId || a.id === projectId) ? 1 : 0;
        const bBoost = projectId && (b.projectId === projectId || b.id === projectId) ? 1 : 0;
        if (aBoost !== bBoost) return bBoost - aBoost;
        return b.sourceUpdatedAt.localeCompare(a.sourceUpdatedAt);
      })
      .slice(0, 4)
      .map((doc) =>
        buildMockSearchHit(
          { doc, base: 1, match: 'exact', reasons: ['recent'] },
          actor,
          doc.title,
          'instant',
        ),
      );

  return {
    groups: {
      task: pick('task') as SearchTaskHit[],
      letter: pick('letter') as SearchLetterHit[],
      project: pick('project') as SearchProjectHit[],
      project_node: pick('project_node') as SearchProjectNodeHit[],
    },
  };
}
