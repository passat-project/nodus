import type { SearchSort, SearchSourceType } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { SEARCH_SNIPPET_END, SEARCH_SNIPPET_START } from '@nodus/contracts';
import {
  attachmentFtsMatchesCteSql,
  attachmentHeadlineSql,
  attachmentTrgmCountUnionSql,
  attachmentTrgmLegCteSql,
  filePagesLegSql,
  type AttachmentTrgmCandidate,
} from './search-query-attachments.sql.js';
import {
  buildAttachmentTsqExpr,
  buildTsqExpr,
  cursorPredicateSql,
  type SearchCursor,
} from './search-query-tsq.sql.js';

export type { SearchCursor };

/**
 * SQL трёхноги запроса поиска (#952, Р7/Р14). Отдельно от репозитория: текст
 * запроса — самая изменяемая и самая опасная часть (инъекции, индексы),
 * её держим одной единицей ответственности.
 *
 * Ноги: `exact` (равенство/префикс title, номер, рег. номер, шифр), `fts`
 * (`websearch_to_tsquery('russian')`, top-300 по `ts_rank_cd`), `trgm`
 * (опечатки, только если FTS дал < 5), `counterparty` (письма контрагентов,
 * найденных живым поиском CRM). Строка попадает в `merged` один раз:
 * `base = max(ног)`. Итог: `base × вес типа × буст точного × свежесть ×
 * буст участия`, `score_int = clamp(round(raw×10000), 0, 100000)`; наружу
 * отдаётся `scoreInt/100000` — сырые скоры не уходят (STRESS).
 *
 * Индексы: `search_tsv(...)` — ровно та же функция, что в expression-GIN;
 * триграммы — оператором `<%` (порог `pg_trgm.word_similarity_threshold`
 * ставится SET LOCAL в транзакции); rank не индексируется — окна топ-N
 * ограничивают сортировку.
 */

export interface SearchSqlParams {
  q: string;
  /** `q%` с экранированными `%`/`_`/`\` (F1). */
  likePrefix: string;
  /** Цифры номера задачи («ПП-123» → «123») или null. */
  digits: string | null;
  actorId: string;
  /** Включённые модулями типы — база фасетов и счётчиков. */
  enabledTypes: readonly SearchSourceType[];
  /** Выбранные пользователем типы (подмножество enabledTypes). */
  types: readonly SearchSourceType[];
  /** Pre-filter видимости (SearchVisibilityService), алиас `doc`. */
  visibility: Prisma.Sql;
  projectId?: string;
  /** Мягкий буст ранжирования для сущностей указанного (уже проверенного на видимость) проекта (#1395). */
  boostProjectId?: string | null;
  /** Поиск внутри одной беседы (#956): фильтр строк проекции по
   *  `conversation_id`; у остальных источников колонка null — они отсекаются. */
  conversationId?: string;
  /** Если `spaceIds` переданы без других типов — ограничиваем выборку только `kb_page` (#1250). */
  restrictToKbSpaces?: boolean;
  /** Исключить конфиденциальные и ИИ-запрещённые сущности (`doc.confidential = false AND doc.ai_excluded = false`, ADR-0050; `mode=semantic` и ИИ). */
  excludeConfidential?: boolean;
  /** Список ID всех секретных проектов для query-time defense-in-depth при `excludeConfidential = true` (#1709). */
  secretProjectIds?: readonly string[];
  /** Предвычисленные кандидаты мягкого `pg_trgm` fallback по `file_text_pages` (#1250). */
  attachmentTrgmHits?: readonly AttachmentTrgmCandidate[];
  /**
   * Предвычисленные `file_id` вложений узкого скоупа (`conversationId`/`projectId`, #1774):
   * `undefined` — глобальный ограниченный путь, `[]` — вложений нет (0 мс на ветки `file_text_pages`),
   * непустой массив — bind-фильтр `ftp.file_id = ANY(...)` для `BitmapAnd`.
   */
  scopedAttachmentFileIds?: readonly string[];
  /** Отключить `trgm_leg` по `doc.title` для длинных естественных вопросов (`> 4` слов, #1269). */
  disableTitleTrigram?: boolean;
  from?: Date;
  /** Верхняя граница периода не включается (`to` + 1 день). */
  toExclusive?: Date;
  counterpartyIds: readonly string[];
  sort: SearchSort;
  cursor: SearchCursor | null;
  limit: number;
}

const HEADLINE_OPTIONS = `StartSel=${SEARCH_SNIPPET_START},StopSel=${SEARCH_SNIPPET_END},MaxWords=24,MinWords=8,MaxFragments=2`;

/** Фильтры строки до ног: типы источников, проект, беседа, базы знаний, период, видимость. */
export function baseFilter(
  p: SearchSqlParams,
  typesOverride?: readonly SearchSourceType[],
): Prisma.Sql {
  const dates = p.from !== undefined || p.toExclusive !== undefined;
  const scopeTypes = typesOverride ?? p.enabledTypes;
  return Prisma.sql`
    doc.source_type = ANY(${[...scopeTypes]}::text[])
    ${p.projectId ? Prisma.sql`AND doc.project_id = ${p.projectId}::uuid` : Prisma.empty}
    ${p.conversationId ? Prisma.sql`AND doc.conversation_id = ${p.conversationId}::uuid` : Prisma.empty}
    ${p.restrictToKbSpaces ? Prisma.sql`AND doc.source_type = 'kb_page'` : Prisma.empty}
    ${
      p.excludeConfidential
        ? Prisma.sql`AND doc.confidential = false AND doc.ai_excluded = false ${
            p.secretProjectIds && p.secretProjectIds.length > 0
              ? Prisma.sql`AND (doc.project_id IS NULL OR doc.project_id <> ALL(${[...p.secretProjectIds]}::uuid[]))`
              : Prisma.empty
          }`
        : Prisma.empty
    }
    ${p.from ? Prisma.sql`AND doc.source_created_at >= ${p.from}` : Prisma.empty}
    ${p.toExclusive ? Prisma.sql`AND doc.source_created_at < ${p.toExclusive}` : Prisma.empty}
    ${dates ? Prisma.sql`AND doc.source_type <> 'employee'` : Prisma.empty}
    AND ${p.visibility}
  `;
}

/** Точная нога: полное совпадение title/номера/рег. номера/шифра или префикс.
 *  `lower(doc.title) LIKE lower(...)` совпадает с expression-индексом
 *  `search_documents_title_prefix_idx (lower(title) text_pattern_ops)` (#1264);
 *  точные равенства `regNumber`/`code` — btree-индексы P0, а регистронезависимый
 *  префиксный `LIKE` закрыт частичными `text_pattern_ops`-индексами с явным
 *  `IS NOT NULL` (#1695), чтобы на 1M+ строк `BitmapOr` не деградировал в Seq Scan.
 *  `ESCAPE '\\'` в шаблонной строке TS даёт SQL `ESCAPE '\'`. */
export function exactCondition(
  p: Pick<SearchSqlParams, 'q' | 'likePrefix' | 'digits'>,
): Prisma.Sql {
  return Prisma.sql`(
    lower(doc.title) = lower(${p.q})
    OR lower(doc.title) LIKE lower(${p.likePrefix}) ESCAPE '\\'
    ${p.digits ? Prisma.sql`OR (doc.source_type = 'task' AND doc.payload->>'number' = ${p.digits})` : Prisma.empty}
    OR doc.payload->>'regNumber' = ${p.q}
    OR (doc.payload->>'regNumber' IS NOT NULL AND lower(doc.payload->>'regNumber') LIKE lower(${p.likePrefix}) ESCAPE '\\')
    OR doc.payload->>'code' = ${p.q}
    OR (doc.payload->>'code' IS NOT NULL AND lower(doc.payload->>'code') LIKE lower(${p.likePrefix}) ESCAPE '\\')
  )`;
}

/** CTE ног и слияние по (source_type, source_id). Внутри ног фильтруем строго по `p.types` ДО `LIMIT` (#1264). */
function ctePrefix(p: SearchSqlParams): Prisma.Sql {
  const base = baseFilter(p, p.types);
  const attTrgmHits = p.attachmentTrgmHits ?? [];
  const attTrgmLeg = attachmentTrgmLegCteSql(attTrgmHits);
  const attTrgmUnion =
    attTrgmHits.length === 0 ? Prisma.empty : Prisma.sql`UNION ALL SELECT * FROM att_trgm_leg`;
  const ftsWindowOrder =
    p.sort === 'newest'
      ? Prisma.sql`ORDER BY doc.source_created_at DESC, doc.source_id ASC`
      : Prisma.sql`ORDER BY r DESC, doc.source_id ASC`;
  const counterpartyLeg =
    p.counterpartyIds.length === 0
      ? Prisma.empty
      : Prisma.sql`,
        cp_leg AS (
          SELECT doc.source_type, doc.source_id, 0.8::float8 AS score_base, 'cp'::text AS leg
          FROM search_documents doc
          WHERE ${base}
            AND doc.counterparty_id = ANY(${[...p.counterpartyIds]}::uuid[])
          ORDER BY doc.source_created_at DESC, doc.source_id ASC
          LIMIT 300
        )`;
  const counterpartyUnion =
    p.counterpartyIds.length === 0 ? Prisma.empty : Prisma.sql`UNION ALL SELECT * FROM cp_leg`;
  return Prisma.sql`
    WITH tsq AS (SELECT ${buildTsqExpr(p.q)} AS q),
    att_tsq AS (SELECT ${buildAttachmentTsqExpr(p.q)} AS q),
    exact_leg AS (
      SELECT doc.source_type, doc.source_id, 1.0::float8 AS score_base, 'exact'::text AS leg
      FROM search_documents doc
      WHERE ${base}
        AND ${exactCondition(p)}
      ORDER BY doc.source_created_at DESC, doc.source_id ASC
      LIMIT 1000
    ),
    fts_leg AS (
      SELECT ranked.source_type, ranked.source_id,
             ranked.r::float8 AS score_base, 'fts'::text AS leg
      FROM (
        SELECT doc.source_type, doc.source_id,
               ts_rank_cd(search_tsv(doc.title, doc.body, doc.keywords), tsq.q, 32) AS r
        FROM search_documents doc, tsq
        WHERE ${base}
          AND search_tsv(doc.title, doc.body, doc.keywords) @@ tsq.q
        ${ftsWindowOrder}
        LIMIT 300
      ) ranked
    ),
    ${filePagesLegSql(base, p.sort, p.scopedAttachmentFileIds)},
    trgm_leg AS (
      ${
        p.disableTitleTrigram
          ? Prisma.sql`SELECT NULL::text AS source_type, NULL::uuid AS source_id, 0::float8 AS score_base, 'trgm'::text AS leg WHERE false`
          : Prisma.sql`
              SELECT doc.source_type, doc.source_id,
                     (word_similarity(${p.q}, doc.title) * 0.5)::float8 AS score_base,
                     'trgm'::text AS leg
              FROM search_documents doc
              WHERE ${base}
                AND (
                  SELECT count(*) FROM (
                    SELECT source_type, source_id FROM fts_leg
                    UNION
                    SELECT source_type, source_id FROM file_pages_leg
                  ) fts_unique
                ) < 5
                AND ${p.q} <% doc.title
              ORDER BY word_similarity(${p.q}, doc.title) DESC
              LIMIT 100
            `
      }
    )${attTrgmLeg}${counterpartyLeg},
    legs AS (
      SELECT * FROM exact_leg
      UNION ALL SELECT * FROM fts_leg
      UNION ALL SELECT * FROM file_pages_leg
      UNION ALL SELECT * FROM trgm_leg
      ${attTrgmUnion}
      ${counterpartyUnion}
    ),
    merged AS (
      SELECT source_type, source_id, max(score_base) AS base,
             bool_or(leg = 'exact') AS exact_leg,
             bool_or(leg = 'fts') AS fts_leg,
             bool_or(leg = 'trgm') AS trgm_leg,
             bool_or(leg = 'cp') AS cp_leg
      FROM legs
      GROUP BY source_type, source_id
    )
  `;
}

/** Счётчики по типам для `total`/фасетов — все фильтры, КРОМЕ выбранных
 *  типов, и полный предикат совпадения (без окон ног): иначе на общих словах
 *  `total` упирался бы в окно FTS-ноги (300), а не в кап 1000 (Р14, #952).
 *  Ветка вложений (`att_matches`) и триграмм вложений (`attTrgmUnion`) вынесены
 *  в отдельные CTE с `UNION ALL` + `GROUP BY` (#1281), чтобы не ломать `BitmapOr`
 *  по индексам `search_documents` коррелированным `OR EXISTS`. */
export function buildCountsSql(p: SearchSqlParams, includeTrigram: boolean): Prisma.Sql {
  const base = baseFilter(p);
  const trigram = includeTrigram ? Prisma.sql`OR ${p.q} <% doc.title` : Prisma.empty;
  const attTrgmUnion = attachmentTrgmCountUnionSql(base, p.attachmentTrgmHits ?? []);
  const counterparty =
    p.counterpartyIds.length === 0
      ? Prisma.empty
      : Prisma.sql`OR doc.counterparty_id = ANY(${[...p.counterpartyIds]}::uuid[])`;
  return Prisma.sql`
    WITH tsq AS (SELECT ${buildTsqExpr(p.q)} AS q),
    att_tsq AS (SELECT ${buildAttachmentTsqExpr(p.q)} AS q),
    doc_matches AS (
      SELECT doc.source_type, doc.source_id,
             (search_tsv(doc.title, doc.body, doc.keywords) @@ tsq.q) AS doc_fts,
             false AS att_fts
      FROM search_documents doc, tsq
      WHERE ${base}
        AND (${exactCondition(p)} OR search_tsv(doc.title, doc.body, doc.keywords) @@ tsq.q ${trigram} ${counterparty})
    ),
    att_matches AS (${attachmentFtsMatchesCteSql(base, p.scopedAttachmentFileIds, p.enabledTypes)}),
    combined AS (
      SELECT source_type, source_id, bool_or(doc_fts) AS doc_fts, bool_or(att_fts) AS att_fts
      FROM (SELECT * FROM doc_matches UNION ALL SELECT * FROM att_matches ${attTrgmUnion}) u
      GROUP BY source_type, source_id
    )
    SELECT source_type, count(*)::int AS cnt,
           count(*) FILTER (WHERE doc_fts OR att_fts)::int AS fts_cnt,
           count(*) FILTER (WHERE att_fts)::int AS att_fts_cnt
    FROM combined
    GROUP BY source_type
  `;
}

/** Страница выдачи: скоринг, причины, сниппет, курсор. */
export function buildPageSql(p: SearchSqlParams): Prisma.Sql {
  const types = Prisma.sql`doc.source_type = ANY(${[...p.types]}::text[])`;
  const cursor = cursorPredicateSql(p.cursor);
  const order =
    p.sort === 'relevance'
      ? Prisma.sql`ORDER BY s.score_int DESC, s.source_type ASC, s.source_id ASC`
      : Prisma.sql`ORDER BY s.source_created_at DESC, s.source_type ASC, s.source_id ASC`;
  return Prisma.sql`
    ${ctePrefix(p)}
    , scored AS (
      SELECT doc.source_type, doc.source_id, doc.title, doc.body, doc.payload,
             doc.source_created_at, doc.author_id, doc.participant_ids,
             doc.confidential, doc.ai_excluded, doc.attachment_file_ids,
             m.exact_leg, m.fts_leg, m.trgm_leg, m.cp_leg,
             LEAST(100000, GREATEST(0, round(
               10000.0
               * m.base
               * CASE doc.source_type
                   WHEN 'project' THEN 1.10 WHEN 'employee' THEN 1.10
                   WHEN 'task' THEN 1.05 WHEN 'letter' THEN 1.05 WHEN 'project_node' THEN 1.05 WHEN 'kb_page' THEN 1.05 ELSE 0.95
                 END
               * CASE WHEN m.exact_leg THEN 1.4 ELSE 1.0 END
               ${
                 p.boostProjectId
                   ? Prisma.sql`* CASE WHEN doc.project_id = ${p.boostProjectId}::uuid THEN 1.35 ELSE 1.0 END`
                   : Prisma.empty
               }
               * CASE doc.source_type
                   WHEN 'employee' THEN 1.0
                   WHEN 'kb_page' THEN 1.0
                   WHEN 'message' THEN 0.7 + 0.3 * exp(-GREATEST(0, EXTRACT(EPOCH FROM (now() - doc.source_created_at))) / 604800.0)
                   WHEN 'task' THEN 0.7 + 0.3 * exp(-GREATEST(0, EXTRACT(EPOCH FROM (now() - doc.source_created_at))) / 2592000.0)
                   WHEN 'letter' THEN 0.7 + 0.3 * exp(-GREATEST(0, EXTRACT(EPOCH FROM (now() - doc.source_created_at))) / 2592000.0)
                   ELSE 0.7 + 0.3 * exp(-GREATEST(0, EXTRACT(EPOCH FROM (now() - doc.source_created_at))) / 7776000.0)
                 END
               * CASE
                   WHEN doc.source_type IN ('task','letter') AND doc.participant_ids @> ARRAY[${p.actorId}]::uuid[]
                   THEN 1.1 ELSE 1.0
                 END
             )))::int AS score_int
      FROM search_documents doc
      JOIN merged m ON m.source_type = doc.source_type AND m.source_id = doc.source_id
      WHERE ${types}
    )
    SELECT s.source_type, s.source_id, s.title, s.body, s.payload, s.source_created_at,
           -- Микросекунды для курсора (#1328): JS Date отсекает до мс, а в БД
           -- timestamptz хранит мкс — курсор в мс терял строки той же милли-
           -- секунды на границе страницы.
           to_char(s.source_created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS source_created_at_iso,
           s.author_id, s.participant_ids, s.score_int,
           s.exact_leg, s.fts_leg, s.trgm_leg, s.cp_leg,
           (
             lower(s.title) = lower(${p.q})
             OR lower(s.title) LIKE lower(${p.likePrefix}) ESCAPE '\\'
             OR to_tsvector('russian', s.title) @@ tsq.q
           ) AS title_hit,
           (to_tsvector('russian', s.body) @@ tsq.q) AS body_hit,
           (
             ${p.digits ? Prisma.sql`(s.source_type = 'task' AND s.payload->>'number' = ${p.digits}) OR ` : Prisma.empty}
             s.payload->>'regNumber' = ${p.q}
             OR s.payload->>'code' = ${p.q}
           ) AS number_hit,
           (
             s.source_type <> 'employee'
             AND EXTRACT(EPOCH FROM (now() - s.source_created_at)) <
               CASE s.source_type
                 WHEN 'message' THEN 302400
                 WHEN 'project' THEN 3888000
                 ELSE 1296000
               END
           ) AS recent_hit,
           CASE
             WHEN s.confidential = false AND s.ai_excluded = false AND cardinality(s.attachment_file_ids) > 0
             THEN COALESCE(
               NULLIF(${attachmentHeadlineSql(HEADLINE_OPTIONS)}, ''),
               CASE
                 WHEN to_tsvector('russian', s.body) @@ tsq.q
                 THEN ts_headline('russian', s.body, tsq.q, ${HEADLINE_OPTIONS})
                 ELSE ''
               END
             )
             WHEN to_tsvector('russian', s.body) @@ tsq.q
             THEN ts_headline('russian', s.body, tsq.q, ${HEADLINE_OPTIONS})
             ELSE ''
           END AS body_headline
    FROM scored s, tsq, att_tsq
    ${cursor}
    ${order}
    LIMIT ${p.limit + 1}
  `;
}
