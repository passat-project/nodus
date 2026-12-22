import type { SearchSourceType } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { safeSliceUtf16, snippetAround } from './search-text.js';

/**
 * Мягкий `pg_trgm` fallback по постраничному тексту вложений (`file_text_pages`, #1250, #1281, #1774).
 *
 * Вынесено в отдельный модуль по инварианту I5 (≤ 300 строк):
 * - отбирает до `TRGM_PAGE_LIMIT` страниц-кандидатов ДО соединения с `search_documents`
 *   (с опциональным bind-фильтром `ftp.file_id = ANY($scoped)` для `BitmapAnd` в узком скоупе
 *   беседы/проекта);
 * - соединяет с `search_documents` через одиночный GIN overlap `&&` вместо N-кратного `Nested Loop`;
 * - нарезает безопасное окно сниппета ≤ 2 КБ на стороне PostgreSQL и помечает `[скриншот]` / `[стр. N]`.
 */

/** Сырая строка кандидата из триграммного fallback-поиска по `file_text_pages`. */
export interface AttachmentTrgmRawRow {
  source_type: SearchSourceType;
  source_id: string;
  sim: number;
  page: number;
  file_kind: string | null;
  page_text: string;
}

/** Подготовленный кандидат триграммного совпадения по вложению для вливания в общий скоринг. */
export interface AttachmentTrgmCandidate {
  sourceType: SearchSourceType;
  sourceId: string;
  scoreBase: number;
  snippet: string;
}

/** Минимальная длина слова для запуска мягкого `pg_trgm` fallback по тексту вложений (#1250). */
const MIN_LONG_WORD_LENGTH = 5;
/** Потолок страниц `file_text_pages`, отбираемых до соединения с `file_objects`/`search_documents` (#1774). */
const MAX_ATTACHMENT_TRGM_PAGES = 200;
/** Потолок кандидатов триграммного fallback по `file_text_pages` за один запрос. */
const MAX_ATTACHMENT_TRGM_CANDIDATES = 50;
/** Предел длины фрагмента страницы, выгружаемого из PostgreSQL в Node для сборки сниппета (защита от DoS). */
const MAX_ATTACHMENT_SNIPPET_SOURCE_CHARS = 2_048;
/** Радиус окна (влево от найденного якоря) при нарезке фрагмента на стороне PostgreSQL. */
const SQL_SNIPPET_LOOKBEHIND = 600;
/** Длина окна, вырезаемого на стороне PostgreSQL вокруг найденного якоря. */
const SQL_SNIPPET_WINDOW_CHARS = 1_600;

/**
 * Проверяет, содержит ли поисковый запрос хотя бы одно буквенное слово длиной ≥ 5 символов.
 * Короткие слова/коды не гоняют триграммный поиск по длинным страницам OCR.
 */
export function hasLongWordForAttachmentTrgm(query: string): boolean {
  return /[А-Яа-яЁёІіЎўA-Za-z]{5,}/.test(query);
}

/**
 * Извлекает пару коротких подстрок-якорей (префикс и суффикс самого длинного слова запроса)
 * для нарезки ограниченного окна `substr` прямо на стороне PostgreSQL.
 */
function sqlAnchorHints(query: string): [string, string] {
  const words = query
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= MIN_LONG_WORD_LENGTH)
    .sort((a, b) => b.length - a.length);
  const longest = words[0]?.toLowerCase() ?? '';
  if (longest.length >= MIN_LONG_WORD_LENGTH) {
    const half = Math.max(3, Math.floor(longest.length / 2));
    return [longest.slice(0, half), longest.slice(-half)];
  }
  const fallback = query.trim().toLowerCase().slice(0, 32);
  return [fallback, fallback];
}

/**
 * SQL-запрос мягкого `pg_trgm` fallback по `file_text_pages` (выполняется с
 * `SET LOCAL pg_trgm.word_similarity_threshold = 0.55`, когда FTS по вложениям дал 0).
 *
 * Защита производительности (#1774):
 * - при наличии `scopedFileIds` (`conversationId`/`projectId`) фильтрует `ftp.file_id = ANY($arr::uuid[])`
 *   до чтения heap (`BitmapAnd` с `file_text_pages_text_trgm_idx`);
 * - ставит ранний `LIMIT 200` в `MATERIALIZED` CTE `trgm_pages` до `JOIN search_documents`;
 * - соединяет с `search_documents` через одиночный GIN overlap `doc.attachment_file_ids && fa.file_ids`;
 * - дедуплицирует по `(source_type, source_id)` во внешнем `ORDER BY best.sim DESC LIMIT 50`
 *   и ограничивает выгружаемый текст окном ≤ 2 КБ.
 */
export function attachmentTrgmCandidatesSql(
  q: string,
  baseFilterSql: Prisma.Sql,
  scopedFileIds?: readonly string[],
): Prisma.Sql {
  const [hintHead, hintTail] = sqlAnchorHints(q);
  const scopedPredicate =
    scopedFileIds && scopedFileIds.length > 0
      ? Prisma.sql`AND ftp.file_id = ANY(${[...scopedFileIds]}::uuid[])`
      : Prisma.empty;
  return Prisma.sql`
    WITH trgm_pages AS MATERIALIZED (
      SELECT ftp.file_id,
             ftp.version,
             ftp.page,
             ftp.text,
             word_similarity(${q}, ftp.text)::float8 AS sim
      FROM file_text_pages ftp
      WHERE ftp.ocr_status = 'ready'
        ${scopedPredicate}
        AND ${q} <% ftp.text
      LIMIT ${MAX_ATTACHMENT_TRGM_PAGES}
    ),
    live_pages AS MATERIALIZED (
      SELECT tp.file_id,
             tp.page,
             tp.text AS full_text,
             tp.sim,
             fte.kind AS file_kind
      FROM trgm_pages tp
      JOIN file_objects fo ON fo.id = tp.file_id
      LEFT JOIN file_text_extracts fte ON fte.file_id = tp.file_id
      WHERE fo.deleted_at IS NULL
        AND fo.scan_status <> 'infected'
        AND fo.version = tp.version
    ),
    trgm_file_arr AS MATERIALIZED (
      SELECT array_agg(DISTINCT lp.file_id) AS file_ids
      FROM live_pages lp
    ),
    trgm_matched_docs AS MATERIALIZED (
      SELECT doc.source_type,
             doc.source_id,
             doc.attachment_file_ids
      FROM trgm_file_arr fa
      JOIN search_documents doc
        ON fa.file_ids IS NOT NULL
       AND doc.attachment_file_ids && fa.file_ids
      WHERE ${baseFilterSql}
        AND doc.confidential = false
        AND doc.ai_excluded = false
        AND cardinality(doc.attachment_file_ids) > 0
    ),
    top AS (
      SELECT best.source_type,
             best.source_id,
             best.sim,
             best.page,
             best.file_kind,
             best.full_text
      FROM (
        SELECT DISTINCT ON (doc.source_type, doc.source_id)
               doc.source_type,
               doc.source_id,
               lp.sim,
               lp.page,
               lp.file_kind,
               lp.full_text
        FROM trgm_matched_docs doc
        CROSS JOIN LATERAL unnest(doc.attachment_file_ids) AS af(file_id)
        JOIN live_pages lp ON lp.file_id = af.file_id
        ORDER BY doc.source_type, doc.source_id, lp.sim DESC, lp.page ASC
      ) best
      ORDER BY best.sim DESC, best.source_type ASC, best.source_id ASC
      LIMIT ${MAX_ATTACHMENT_TRGM_CANDIDATES}
    )
    SELECT top.source_type,
           top.source_id,
           top.sim,
           top.page,
           top.file_kind,
           CASE
             WHEN pos.p > 0 THEN substr(
               top.full_text,
               greatest(1, pos.p - ${SQL_SNIPPET_LOOKBEHIND}),
               ${SQL_SNIPPET_WINDOW_CHARS}
             )
             ELSE left(top.full_text, ${MAX_ATTACHMENT_SNIPPET_SOURCE_CHARS})
           END AS page_text
    FROM top
    CROSS JOIN LATERAL (
      SELECT COALESCE(
        CASE WHEN ${hintHead} <> '' THEN NULLIF(strpos(lower(top.full_text), ${hintHead}), 0) END,
        CASE WHEN ${hintTail} <> '' THEN NULLIF(strpos(lower(top.full_text), ${hintTail}), 0) END,
        0
      ) AS p
    ) pos
    ORDER BY top.sim DESC, top.source_type ASC, top.source_id ASC
  `;
}

/** Строит безопасный сниппет с префиксом `[скриншот]` / `[стр. N]` для триграммного совпадения. */
export function mapAttachmentTrgmRows(
  rows: readonly AttachmentTrgmRawRow[],
  query: string,
): AttachmentTrgmCandidate[] {
  return rows.map((row) => {
    const label = row.file_kind === 'image' ? '[скриншот] ' : `[стр. ${row.page}] `;
    // Defense-in-depth: ограничиваем буфер без разрыва UTF-16 суррогатной пары даже без SQL-нарезки (#1269).
    const bounded = safeSliceUtf16(row.page_text ?? '', MAX_ATTACHMENT_SNIPPET_SOURCE_CHARS);
    // Подбираем слово-якорь (или корень при OCR-опечатке); санитизация C0 выполняется один раз в `snippetAround`.
    const anchor = pickFuzzyAnchor(bounded, query);
    const body = snippetAround(bounded, anchor);
    return {
      sourceType: row.source_type,
      sourceId: row.source_id,
      scoreBase: Math.max(0.05, Math.min(0.6, row.sim * 0.55)),
      snippet: `${label}${body}`.trim(),
    };
  });
}

/** Находит лучшее слово-якорь в тексте страницы для позиционирования окна сниппета при опечатке. */
function pickFuzzyAnchor(text: string, query: string): string {
  const lower = text.toLowerCase();
  const trimmed = query.trim();
  if (trimmed && lower.includes(trimmed.toLowerCase())) return trimmed;
  const words = trimmed
    .split(/\s+/)
    .filter((w) => w.length >= MIN_LONG_WORD_LENGTH)
    .sort((a, b) => b.length - a.length);
  for (const word of words) {
    const lowWord = word.toLowerCase();
    // Пробуем префикс/суффикс из половины слова: при 1–2 OCR-опечатках одна из половин совпадёт.
    const half = Math.max(3, Math.floor(lowWord.length / 2));
    const head = lowWord.slice(0, half);
    if (lower.includes(head)) return head;
    const tail = lowWord.slice(-half);
    if (lower.includes(tail)) return tail;
  }
  return trimmed;
}

/** Формирует CTE `att_trgm_leg` из предвычисленных кандидатов триграммного fallback вложений. */
export function attachmentTrgmLegCteSql(hits: readonly AttachmentTrgmCandidate[]): Prisma.Sql {
  if (hits.length === 0) return Prisma.empty;
  const tuples = hits.map(
    (hit) =>
      Prisma.sql`(${hit.sourceType}::text, ${hit.sourceId}::uuid, ${hit.scoreBase}::float8, 'trgm'::text)`,
  );
  return Prisma.sql`,
    att_trgm_leg (source_type, source_id, score_base, leg) AS (
      VALUES ${Prisma.join(tuples)}
    )`;
}

/** Ветка `UNION ALL` для подсчёта предвычисленных кандидатов триграммного fallback вложений (#1281). */
export function attachmentTrgmCountUnionSql(
  baseFilterSql: Prisma.Sql,
  hits: readonly AttachmentTrgmCandidate[],
): Prisma.Sql {
  if (hits.length === 0) return Prisma.empty;
  const pairs = hits.map((hit) => Prisma.sql`(${hit.sourceType}::text, ${hit.sourceId}::uuid)`);
  return Prisma.sql`
    UNION ALL
    SELECT doc.source_type, doc.source_id,
           false AS doc_fts,
           false AS att_fts
    FROM search_documents doc
    WHERE ${baseFilterSql}
      AND doc.confidential = false
      AND doc.ai_excluded = false
      AND (doc.source_type, doc.source_id) IN (${Prisma.join(pairs)})
  `;
}
