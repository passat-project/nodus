import type { SearchSort, SearchSourceType } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { safeSliceUtf16, snippetAround } from './search-text.js';

/**
 * SQL-фрагменты поиска по постраничному тексту вложений (`file_text_pages`, #1246, #1250, #1281).
 *
 * Вынесены из `search-query.sql.ts` по инварианту I5 (≤ 300 значащих строк):
 * - FTS-нога `file_pages_leg` и CTE `attachmentFtsMatchesCteSql` через GIN `@>` по `attachment_file_ids`
 *   (строго с `doc.confidential = false`, без `OR EXISTS`, чтобы не ломать `BitmapOr` на `search_documents`);
 * - мягкий `pg_trgm` fallback по страницам для длинных слов (≥ 5 букв, порог `0.55` через `SET LOCAL`);
 * - сборка сниппета с меткой источника `[скриншот]` / `[стр. N]` через `LEFT JOIN file_text_extracts`.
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
 * Тело CTE `att_matches` для `buildCountsSql` (#1281): находит документы с FTS-совпадением
 * в живых незаражённых вложениях через GIN `file_text_pages_tsv_expr_idx` + GIN `@>` по
 * `search_documents.attachment_file_ids`, не ломая `BitmapOr` на основной ветке `doc_matches`.
 */
export function attachmentFtsMatchesCteSql(baseFilterSql: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`
    SELECT DISTINCT doc.source_type, doc.source_id,
           false AS doc_fts,
           true AS att_fts
    FROM file_text_pages ftp
    CROSS JOIN tsq
    JOIN file_objects fo ON fo.id = ftp.file_id
    JOIN search_documents doc ON doc.attachment_file_ids @> ARRAY[ftp.file_id]
    WHERE ${baseFilterSql}
      AND doc.confidential = false
      AND doc.ai_excluded = false
      AND cardinality(doc.attachment_file_ids) > 0
      AND fo.deleted_at IS NULL
      AND fo.scan_status <> 'infected'
      AND fo.version = ftp.version
      AND ftp.ocr_status = 'ready'
      AND to_tsvector('russian', coalesce(ftp.text, '')) @@ tsq.q
  `;
}

/** CTE постраничной FTS-ноги `file_pages_leg` (100+ стр. PDF и скриншоты, ADR-0050/ADR-0052/#1264/#1281). */
export function filePagesLegSql(
  baseFilterSql: Prisma.Sql,
  sort: SearchSort = 'relevance',
): Prisma.Sql {
  const windowOrder =
    sort === 'newest'
      ? Prisma.sql`ORDER BY max(doc.source_created_at) DESC, doc.source_id ASC`
      : Prisma.sql`ORDER BY r DESC, doc.source_id ASC`;
  return Prisma.sql`
    file_pages_leg AS (
      SELECT ranked.source_type, ranked.source_id,
             ranked.r::float8 AS score_base, 'fts'::text AS leg
      FROM (
        SELECT doc.source_type, doc.source_id,
               max(ts_rank_cd(to_tsvector('russian', coalesce(ftp.text, '')), tsq.q, 32)) AS r
        FROM file_text_pages ftp
        CROSS JOIN tsq
        JOIN file_objects fo ON fo.id = ftp.file_id
        JOIN search_documents doc ON doc.attachment_file_ids @> ARRAY[ftp.file_id]
        WHERE ${baseFilterSql}
          AND doc.confidential = false
          AND doc.ai_excluded = false
          AND cardinality(doc.attachment_file_ids) > 0
          AND fo.deleted_at IS NULL
          AND fo.scan_status <> 'infected'
          AND fo.version = ftp.version
          AND ftp.ocr_status = 'ready'
          AND to_tsvector('russian', coalesce(ftp.text, '')) @@ tsq.q
        GROUP BY doc.source_type, doc.source_id
        ${windowOrder}
        LIMIT 300
      ) ranked
    )
  `;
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
 * Оператор `${q} <% ftp.text` ищет подстроку запроса в длинном тексте страницы через GIN-индекс.
 *
 * Дедупликация по `(source_type, source_id)` завёрнута во внешний `ORDER BY best.sim DESC LIMIT N`,
 * чтобы `LIMIT` не обрезал кандидатов по алфавитному порядку `source_type` (`kb_page`/`letter`
 * не вытесняли `message`). Выгрузка текста ограничена окном ≤ 2 КБ на стороне PostgreSQL, чтобы
 * длинные DOCX/PDF не создавали DoS по сети/CPU в Node.
 */
export function attachmentTrgmCandidatesSql(q: string, baseFilterSql: Prisma.Sql): Prisma.Sql {
  const [hintHead, hintTail] = sqlAnchorHints(q);
  return Prisma.sql`
    WITH top AS (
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
               word_similarity(${q}, ftp.text)::float8 AS sim,
               ftp.page,
               fte.kind AS file_kind,
               ftp.text AS full_text
        FROM file_text_pages ftp
        JOIN file_objects fo ON fo.id = ftp.file_id
        JOIN search_documents doc ON doc.attachment_file_ids @> ARRAY[ftp.file_id]
        LEFT JOIN file_text_extracts fte ON fte.file_id = ftp.file_id
        WHERE ${baseFilterSql}
          AND doc.confidential = false
          AND doc.ai_excluded = false
          AND cardinality(doc.attachment_file_ids) > 0
          AND fo.deleted_at IS NULL
          AND fo.scan_status <> 'infected'
          AND fo.version = ftp.version
          AND ftp.ocr_status = 'ready'
          AND ${q} <% ftp.text
        ORDER BY doc.source_type, doc.source_id, sim DESC, ftp.page ASC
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

/** Подзапрос сниппета FTS по `file_text_pages` с меткой `[скриншот]` или `[стр. N]` (#1250). */
export function attachmentHeadlineSql(headlineOptions: string): Prisma.Sql {
  return Prisma.sql`
    COALESCE((
      SELECT (CASE WHEN fte.kind = 'image' THEN '[скриншот] ' ELSE '[стр. ' || ftp.page::text || '] ' END)
             || ts_headline(
               'russian',
               regexp_replace(ftp.text, E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]', '', 'g'),
               tsq.q,
               ${headlineOptions}
             )
      FROM file_text_pages ftp
      JOIN file_objects fo ON fo.id = ftp.file_id
      LEFT JOIN file_text_extracts fte ON fte.file_id = ftp.file_id
      WHERE ftp.file_id = ANY(s.attachment_file_ids)
        AND fo.deleted_at IS NULL
        AND fo.scan_status <> 'infected'
        AND fo.version = ftp.version
        AND ftp.ocr_status = 'ready'
        AND to_tsvector('russian', coalesce(ftp.text, '')) @@ tsq.q
      ORDER BY ts_rank_cd(to_tsvector('russian', coalesce(ftp.text, '')), tsq.q, 32) DESC,
               ftp.page ASC
      LIMIT 1
    ), '')
  `;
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
