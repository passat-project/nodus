import {
  SEARCH_SNIPPET_END,
  SEARCH_SNIPPET_START,
  type SearchMatchMeta,
  type SearchMatchSource,
  type SearchSort,
  type SearchSourceType,
} from '@nodus/contracts';

import { safeUtf16Slice } from '../../core/ai-search/vector-math.js';
import type { SearchResultRow } from './search.repository.js';

/**
 * Чистые алгоритмы гибридного поиска `mode=semantic` (#1252, ADR-0062):
 * - RRF (Reciprocal Rank Fusion, `k = 60`) поверх лексического топ-40 и векторного топ-40;
 * - сборка компактного текста кандидата (≤ 1 050 знаков) для кросс-энкодера `bge-reranker-v2-m3`;
 * - калибровка `relevanceScore` в `[0.00, 0.99]` и Confidence Gate (`< 0.35` без лексического попадания);
 * - определение `matchSource` и `matchMeta` для меток UI (`[стр. N · скан]`, `[скриншот]`, `[голосовое]`, `[глава БЗ]`).
 */

/** Размер лексического окна кандидатов в `mode=semantic` (включая сущности без векторов). */
export const SEMANTIC_LEX_TOP_K = 40;
/** Размер векторного окна уникальных документов из `search_chunks` в `mode=semantic`. */
export const SEMANTIC_VEC_TOP_K = 40;
/** Сколько топ-кандидатов после RRF отправляется в кросс-энкодер реранкер. */
export const SEMANTIC_RERANK_TOP_N = 25;
/** Константа сглаживания Reciprocal Rank Fusion (`1 / (k + rank)`). */
export const SEMANTIC_RRF_K = 60;
/** Порог Confidence Gate: кандидат без лексического попадания ниже порога отбрасывается. */
export const SEMANTIC_CONFIDENCE_GATE = 0.35;
/** Максимальная длина пассажа одного кандидата, передаваемого в кросс-энкодер (с запасом под `--ubatch-size 2048` на сметах/OCR, #1269). */
export const SEMANTIC_PASSAGE_MAX_CHARS = 1_050;

/** Ключ идентификации документа в обеих ветках гибридного поиска. */
export interface SearchDocKey {
  sourceType: SearchSourceType;
  sourceId: string;
}

/** Лучший векторный чанк документа, найденный HNSW-ногой `search_chunks`. */
export interface VectorCandidateChunk {
  sourceType: SearchSourceType;
  sourceId: string;
  fileId: string | null;
  page: number | null;
  headingSlug: string | null;
  headingPath: string | null;
  contextPrefix: string;
  content: string;
  similarity: number;
  fileKind: string | null;
  /** ID сообщений чата, склеенных в этот чанк эпизода/треда (#1269). */
  clusterMessageIds?: readonly string[];
}

/** Кандидат после слияния RRF до вызова реранкера. */
export interface RrfFusedCandidate {
  key: string;
  sourceType: SearchSourceType;
  sourceId: string;
  /** 1-based ранг в лексической ветке (`null`, если документ пришёл только из `pgvector`). */
  rankLex: number | null;
  /** 1-based ранг в векторной ветке (`null`, если у документа нет вектора или он не попал в топ-40). */
  rankVec: number | null;
  rrfScore: number;
}

/** Кандидат после оценки кросс-энкодером реранкером. */
export interface RerankedCandidate<T> {
  item: T;
  sourceType: SearchSourceType;
  sourceId: string;
  sourceCreatedAt: Date;
  rankLex: number | null;
  rrfScore: number;
  relevanceScore: number;
}

/** Бинарное сравнение строк без локали (100% совпадает с SQL-курсором и `<`/`>` в JS). */
function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Стабильный строковый ключ документа `(source_type:source_id)`. */
export function docKeyOf(sourceType: SearchSourceType, sourceId: string): string {
  return `${sourceType}:${sourceId}`;
}

/**
 * Выполняет Reciprocal Rank Fusion (`k = 60`) по упорядоченным спискам лексической и векторной ног.
 * Гарантирует, что сущности без векторов сохраняются из лексической ветки, а ничьи разрешаются
 * детерминированно по `(sourceType, sourceId)`.
 */
export function fuseCandidatesRrf(
  lexKeys: readonly SearchDocKey[],
  vecKeys: readonly SearchDocKey[],
  topN = SEMANTIC_RERANK_TOP_N,
): RrfFusedCandidate[] {
  const byKey = new Map<string, RrfFusedCandidate>();

  for (let i = 0; i < lexKeys.length; i++) {
    const entry = lexKeys[i]!;
    const key = docKeyOf(entry.sourceType, entry.sourceId);
    const rank = i + 1;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, {
        key,
        sourceType: entry.sourceType,
        sourceId: entry.sourceId,
        rankLex: rank,
        rankVec: null,
        rrfScore: 1 / (SEMANTIC_RRF_K + rank),
      });
    }
  }

  for (let i = 0; i < vecKeys.length; i++) {
    const entry = vecKeys[i]!;
    const key = docKeyOf(entry.sourceType, entry.sourceId);
    const rank = i + 1;
    const prev = byKey.get(key);
    const vecContribution = 1 / (SEMANTIC_RRF_K + rank);
    if (prev) {
      if (prev.rankVec === null) {
        prev.rankVec = rank;
        prev.rrfScore += vecContribution;
      }
    } else {
      byKey.set(key, {
        key,
        sourceType: entry.sourceType,
        sourceId: entry.sourceId,
        rankLex: null,
        rankVec: rank,
        rrfScore: vecContribution,
      });
    }
  }

  return [...byKey.values()]
    .sort(
      (a, b) =>
        b.rrfScore - a.rrfScore ||
        compareCodePoint(a.sourceType, b.sourceType) ||
        compareCodePoint(a.sourceId, b.sourceId),
    )
    .slice(0, Math.max(0, topN));
}

export { fuseHybridCandidatesWithChatClusters } from './search-rrf-clusters.js';

/** Округляет и зажимает оценку кросс-энкодера в честный пользовательский диапазон `[0.00, 0.99]`. */
export function calibrateRelevanceScore(rawScore: number): number {
  if (!Number.isFinite(rawScore)) return 0;
  const rounded = Math.round(rawScore * 100) / 100;
  return Math.max(0, Math.min(0.99, rounded));
}

/** Удаляет маркеры подсветки сниппета `\u0001`/`\u0002` перед подачей текста в нейросеть-реранкер. */
function stripSnippetMarkers(text: string): string {
  return text.replaceAll(SEARCH_SNIPPET_START, '').replaceAll(SEARCH_SNIPPET_END, '');
}

/** Извлекает реквизит-идентификатор сущности (`ПП-123`, `regNumber`, `code`) для кросс-энкодера (#1264). */
function extractRefIdentifier(payload: Record<string, unknown> | undefined): string {
  if (!payload) return '';
  const parts: string[] = [];
  const num = payload['number'];
  if (typeof num === 'number' || typeof num === 'string') parts.push(`ПП-${num}`);
  const reg = payload['regNumber'];
  if (typeof reg === 'string' && reg.trim()) parts.push(reg.trim());
  const code = payload['code'];
  if (typeof code === 'string' && code.trim()) parts.push(code.trim());
  return parts.join(' · ');
}

/**
 * Собирает компактный живой текст кандидата (≤ 1 050 знаков) для кросс-энкодера `bge-reranker-v2-m3`:
 * реквизит/номер + заголовок + контекст чанка + лучший векторный чанк или очищенный сниппет/тело документа.
 */
export function buildRerankPassage(
  doc: Pick<SearchResultRow, 'title' | 'body' | 'body_headline'> & {
    payload?: Record<string, unknown>;
  },
  vecChunk: VectorCandidateChunk | undefined,
): string {
  const parts: string[] = [];
  const title = doc.title.trim();
  const prefix = vecChunk?.contextPrefix?.trim() ?? '';
  const refId = extractRefIdentifier(doc.payload);
  if (prefix) parts.push(prefix);
  if (refId && !prefix.includes(refId) && !title.includes(refId)) parts.push(refId);
  if (title && !prefix.includes(title)) parts.push(title);

  const cleanedHeadline = stripSnippetMarkers(doc.body_headline || '').trim();
  const hasAttachmentHeadline =
    cleanedHeadline !== '' && parseHeadlineAttachment(cleanedHeadline).source !== undefined;
  const chunkText = vecChunk?.content?.trim() ?? '';
  // Если лексическая нога нашла совпадение во вложении (`[стр. N]` / `[скриншот]`), а векторный чанк —
  // текстовый (`fileId === null`), передаём реранкеру ОБА фрагмента, чтобы не ослепить кросс-энкодер (#1269).
  if (chunkText) {
    if (!vecChunk?.fileId && hasAttachmentHeadline) parts.push(cleanedHeadline);
    parts.push(chunkText);
  } else {
    const mainText = cleanedHeadline || doc.body.trim();
    if (mainText) parts.push(mainText);
  }

  const joined = parts.join('\n').trim();
  if (!joined) return '—';
  // Режем по границе UTF-16 (`safeUtf16Slice`), чтобы эмодзи на границе не валили JSON в `llama-server /v1/rerank` (#1269).
  return joined.length > SEMANTIC_PASSAGE_MAX_CHARS
    ? safeUtf16Slice(joined, SEMANTIC_PASSAGE_MAX_CHARS)
    : joined;
}

/**
 * Применяет Confidence Gate (`relevanceScore < 0.35` без лексического попадания отсекается)
 * и детерминированно сортирует кандидатов по выбранной пользователем оси (`relevance` | `newest`).
 */
export function applyConfidenceGate<T>(
  candidates: readonly RerankedCandidate<T>[],
  sort: SearchSort,
): RerankedCandidate<T>[] {
  const filtered = candidates.filter(
    (entry) => entry.relevanceScore >= SEMANTIC_CONFIDENCE_GATE || entry.rankLex !== null,
  );
  return filtered.sort((a, b) => {
    if (sort === 'newest') {
      // Строго совпадает с keyset-курсором `(source_created_at DESC, source_type ASC, source_id ASC)` (I7).
      return (
        b.sourceCreatedAt.getTime() - a.sourceCreatedAt.getTime() ||
        compareCodePoint(a.sourceType, b.sourceType) ||
        compareCodePoint(a.sourceId, b.sourceId)
      );
    }
    return (
      b.relevanceScore - a.relevanceScore ||
      compareCodePoint(a.sourceType, b.sourceType) ||
      compareCodePoint(a.sourceId, b.sourceId)
    );
  });
}

/** Извлекает заголовок последней главы из пути вида `Раздел → Подраздел → Глава`. */
function lastHeadingSegment(headingPath: string | null): string | undefined {
  if (!headingPath) return undefined;
  const parts = headingPath
    .split('→')
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : undefined;
}

/** Распознаёт префикс вложения в `body_headline` (`[скриншот] ` или `[стр. N] `). */
export function parseHeadlineAttachment(headline: string): {
  source?: 'attachment_image' | 'attachment_pdf';
  page?: number;
} {
  const trimmed = headline.trimStart();
  if (trimmed.startsWith('[скриншот]')) {
    return { source: 'attachment_image' };
  }
  const pageMatch = /^\[стр\.\s*(\d+)\]/u.exec(trimmed);
  if (pageMatch) {
    const page = Number(pageMatch[1]);
    if (Number.isInteger(page) && page > 0) {
      return { source: 'attachment_pdf', page };
    }
  }
  return {};
}

/**
 * Определяет `matchSource` и `matchMeta` результата для компактных меток UI и прямой навигации
 * к странице скана или главе Базы знаний (#1252).
 */
export function resolveMatchSourceAndMeta(
  row: Pick<
    SearchResultRow,
    'source_type' | 'payload' | 'title_hit' | 'body_hit' | 'body_headline'
  >,
  opts?: {
    vecChunk?: VectorCandidateChunk;
    rankLex?: number | null;
    fileNames?: ReadonlyMap<string, string>;
  },
): { matchSource?: SearchMatchSource; matchMeta?: SearchMatchMeta } {
  const vecChunk = opts?.vecChunk;
  if (vecChunk) {
    if (vecChunk.fileId) {
      const fileName = opts?.fileNames?.get(vecChunk.fileId);
      const isImage =
        vecChunk.fileKind === 'image' || vecChunk.contextPrefix.startsWith('[Скриншот');
      const meta: SearchMatchMeta = {
        ...(isImage ? {} : vecChunk.page && vecChunk.page > 0 ? { page: vecChunk.page } : {}),
        ...(fileName ? { fileName } : {}),
      };
      return {
        matchSource: isImage ? 'attachment_image' : 'attachment_pdf',
        ...(Object.keys(meta).length > 0 ? { matchMeta: meta } : {}),
      };
    }
    // Если лексический сниппет уже указал совпадение во вложении (`[стр. N]`/`[скриншот]`),
    // не перебиваем его `kb_section`/`voice`/`semantic` при текстовом векторном чанке (#1269).
    const headlineAttachment = parseHeadlineAttachment(row.body_headline ?? '');
    if (headlineAttachment.source === 'attachment_image') {
      return { matchSource: 'attachment_image' };
    }
    if (headlineAttachment.source === 'attachment_pdf') {
      return {
        matchSource: 'attachment_pdf',
        ...(headlineAttachment.page ? { matchMeta: { page: headlineAttachment.page } } : {}),
      };
    }
    if (row.source_type === 'kb_page' && (vecChunk.headingSlug || vecChunk.headingPath)) {
      const headingTitle = lastHeadingSegment(vecChunk.headingPath);
      const meta: SearchMatchMeta = {
        ...(vecChunk.headingSlug ? { headingSlug: vecChunk.headingSlug } : {}),
        ...(headingTitle ? { headingTitle } : {}),
      };
      return {
        matchSource: 'kb_section',
        ...(Object.keys(meta).length > 0 ? { matchMeta: meta } : {}),
      };
    }
    // Голосовые сообщения помечаем `[голосовое]` для одиночного сообщения или лексического хита,
    // но не вешаем ложный бейдж на многорепликовый эпизод по одному якорю (#1269).
    const isSingleOrLexical =
      (vecChunk.clusterMessageIds?.length ?? 0) <= 1 || typeof opts?.rankLex === 'number';
    if (
      row.source_type === 'message' &&
      row.payload['hasVoiceTranscript'] === true &&
      isSingleOrLexical
    ) {
      return { matchSource: 'voice' };
    }
    if (opts?.rankLex === null) {
      return { matchSource: 'semantic' };
    }
  }

  const headlineAttachment = parseHeadlineAttachment(row.body_headline ?? '');
  if (headlineAttachment.source === 'attachment_image') {
    return { matchSource: 'attachment_image' };
  }
  if (headlineAttachment.source === 'attachment_pdf') {
    return {
      matchSource: 'attachment_pdf',
      ...(headlineAttachment.page ? { matchMeta: { page: headlineAttachment.page } } : {}),
    };
  }
  const suppressClusterVoice =
    vecChunk !== undefined &&
    vecChunk.fileId === null &&
    (vecChunk.clusterMessageIds?.length ?? 0) > 1 &&
    typeof opts?.rankLex !== 'number';
  if (
    row.source_type === 'message' &&
    row.payload['hasVoiceTranscript'] === true &&
    !suppressClusterVoice
  ) {
    return { matchSource: 'voice' };
  }
  if (row.title_hit) {
    return { matchSource: 'title' };
  }
  if (row.body_hit) {
    return { matchSource: 'body' };
  }
  if (opts?.vecChunk) {
    return { matchSource: 'semantic' };
  }
  return {};
}
