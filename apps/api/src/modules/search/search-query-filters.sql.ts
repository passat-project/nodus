import type { SearchSort, SearchSourceType } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { AttachmentTrgmCandidate } from './search-query-attachments.sql.js';
import type { SearchCursor } from './search-query-tsq.sql.js';

/** Параметры построения SQL-запроса трёхногого поиска и счётчиков фасетов. */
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
  /** Pre-filter видимости с встроенным `excludeConfidential` в единый EXISTS ветки `file` (#1833). */
  nonConfidentialVisibility?: Prisma.Sql;
  /** Pre-filter видимости родителя файла (алиас `parent`, fallback defense-in-depth при `excludeConfidential`, #1833). */
  parentVisibility?: Prisma.Sql;
  projectId?: string;
  /** Мягкий буст ранжирования для сущностей указанного (уже проверенного на видимость) проекта (#1395). */
  boostProjectId?: string | null;
  /** Поиск внутри одной беседы (#956): фильтр строк проекции по `conversation_id`. */
  conversationId?: string;
  /** Если `spaceIds` переданы без других типов — ограничиваем выборку только `kb_page` (#1250). */
  restrictToKbSpaces?: boolean;
  /** Исключить конфиденциальные и ИИ-запрещённые сущности (ADR-0050; `mode=semantic` и ИИ). */
  excludeConfidential?: boolean;
  /** Список ID всех секретных проектов для query-time defense-in-depth при `excludeConfidential = true` (#1709). */
  secretProjectIds?: readonly string[];
  /** Предвычисленные кандидаты мягкого `pg_trgm` fallback по `file_text_pages` (#1250). */
  attachmentTrgmHits?: readonly AttachmentTrgmCandidate[];
  /** Предвычисленные `file_id` вложений узкого скоупа (`conversationId`/`projectId`, #1774). */
  scopedAttachmentFileIds?: readonly string[];
  /** Отключить `trgm_leg` по `doc.title` для длинных естественных вопросов (`> 4` слов, #1269). */
  disableTitleTrigram?: boolean;
  /** Ограничить окно кандидатов `fts_leg` до `3000` строк ДО расчёта `ts_rank_cd` на широких запросах (#1695). */
  capFtsCandidates?: boolean;
  from?: Date;
  /** Верхняя граница периода не включается (`to` + 1 день). */
  toExclusive?: Date;
  counterpartyIds: readonly string[];
  sort: SearchSort;
  cursor: SearchCursor | null;
  limit: number;
}

/**
 * Коэффициент свежести (time-decay) по типу сущности (#1833):
 * - сообщения чатов: сильный спад `0.35..1.00` (τ = 14 дн.), чтобы недавние реплики
 *   не тонули под прошлогодними обсуждениями и документами;
 * - задачи/письма: `0.55..1.00` (τ = 60 дн.); файлы: `0.60..1.00` (τ = 60 дн.);
 * - проекты/папки: `0.75..1.00` (τ = 90 дн.); сотрудники и БЗ не стареют (`1.0`).
 */
export function recencyMultiplierSql(): Prisma.Sql {
  return Prisma.sql`CASE doc.source_type
    WHEN 'employee' THEN 1.0
    WHEN 'kb_page' THEN 1.0
    WHEN 'message' THEN 0.35 + 0.65 * exp(-GREATEST(0, EXTRACT(EPOCH FROM (now() - doc.source_created_at))) / 1209600.0)
    WHEN 'task' THEN 0.55 + 0.45 * exp(-GREATEST(0, EXTRACT(EPOCH FROM (now() - doc.source_created_at))) / 5184000.0)
    WHEN 'letter' THEN 0.55 + 0.45 * exp(-GREATEST(0, EXTRACT(EPOCH FROM (now() - doc.source_created_at))) / 5184000.0)
    WHEN 'file' THEN 0.60 + 0.40 * exp(-GREATEST(0, EXTRACT(EPOCH FROM (now() - doc.source_created_at))) / 5184000.0)
    ELSE 0.75 + 0.25 * exp(-GREATEST(0, EXTRACT(EPOCH FROM (now() - doc.source_created_at))) / 7776000.0)
  END`;
}

/** Фильтры строки до ног: типы источников, проект, беседа, базы знаний, период, видимость. */
export function baseFilter(
  p: SearchSqlParams,
  typesOverride?: readonly SearchSourceType[],
): Prisma.Sql {
  const dates = p.from !== undefined || p.toExclusive !== undefined;
  const scopeTypes = typesOverride ?? p.enabledTypes;
  const includesFile = scopeTypes.includes('file');
  const parentTypes = p.enabledTypes.filter(
    (type) => type === 'task' || type === 'letter' || type === 'message' || type === 'kb_page',
  );
  // При `excludeConfidential` используем единый `nonConfidentialVisibility` (один EXISTS на файл, #1833).
  const effectiveVisibility =
    p.excludeConfidential && p.nonConfidentialVisibility
      ? p.nonConfidentialVisibility
      : p.visibility;
  const needStandaloneFileConfidentialCheck =
    p.excludeConfidential &&
    !p.nonConfidentialVisibility &&
    includesFile &&
    Boolean(p.parentVisibility) &&
    parentTypes.length > 0;
  // При фильтре `projectId` используем индексируемый полуджойн через `search_documents_project_id_idx`
  // + `search_document_files_source_idx`, избегая неиндексируемого `OR doc.acl_kind = 'file'` (#1833).
  const projectFilter = p.projectId
    ? includesFile
      ? Prisma.sql`AND (
          doc.project_id = ${p.projectId}::uuid
          OR (
            doc.source_type = 'file'
            AND doc.source_id IN (
              SELECT sdf_p.file_id
              FROM search_document_files sdf_p
              JOIN search_documents p_doc
                ON p_doc.source_type = sdf_p.source_type
               AND p_doc.source_id = sdf_p.source_id
              WHERE p_doc.project_id = ${p.projectId}::uuid
            )
          )
        )`
      : Prisma.sql`AND doc.project_id = ${p.projectId}::uuid`
    : Prisma.empty;
  return Prisma.sql`
    doc.source_type = ANY(${[...scopeTypes]}::text[])
    ${projectFilter}
    ${p.conversationId ? Prisma.sql`AND doc.conversation_id = ${p.conversationId}::uuid` : Prisma.empty}
    ${p.restrictToKbSpaces ? Prisma.sql`AND doc.source_type = 'kb_page'` : Prisma.empty}
    ${
      p.excludeConfidential
        ? Prisma.sql`AND doc.confidential = false AND doc.ai_excluded = false ${
            p.secretProjectIds && p.secretProjectIds.length > 0
              ? Prisma.sql`AND (doc.project_id IS NULL OR doc.project_id <> ALL(${[...p.secretProjectIds]}::uuid[]))`
              : Prisma.empty
          } ${
            needStandaloneFileConfidentialCheck && p.parentVisibility
              ? Prisma.sql`AND (
                  doc.acl_kind <> 'file'
                  OR EXISTS (
                    SELECT 1
                    FROM search_document_files sdf_nc
                    JOIN search_documents parent
                      ON parent.source_type = sdf_nc.source_type
                     AND parent.source_id = sdf_nc.source_id
                    WHERE sdf_nc.file_id = doc.source_id
                      AND parent.source_type = ANY(${parentTypes}::text[])
                      ${p.projectId ? Prisma.sql`AND parent.project_id = ${p.projectId}::uuid` : Prisma.empty}
                      AND parent.confidential = false
                      AND parent.ai_excluded = false
                      ${
                        p.secretProjectIds && p.secretProjectIds.length > 0
                          ? Prisma.sql`AND (parent.project_id IS NULL OR parent.project_id <> ALL(${[...p.secretProjectIds]}::uuid[]))`
                          : Prisma.empty
                      }
                      AND ${p.parentVisibility}
                  )
                )`
              : Prisma.empty
          }`
        : Prisma.empty
    }
    ${p.from ? Prisma.sql`AND doc.source_created_at >= ${p.from}` : Prisma.empty}
    ${p.toExclusive ? Prisma.sql`AND doc.source_created_at < ${p.toExclusive}` : Prisma.empty}
    ${dates ? Prisma.sql`AND doc.source_type <> 'employee'` : Prisma.empty}
    AND ${effectiveVisibility}
  `;
}

/** Строгое равенство title/номера/рег. номера/шифра (высший приоритет над префиксом, #1833). */
export function exactStrictCondition(p: Pick<SearchSqlParams, 'q' | 'digits'>): Prisma.Sql {
  return Prisma.sql`(
    lower(doc.title) = lower(${p.q})
    ${p.digits ? Prisma.sql`OR (doc.source_type = 'task' AND doc.payload->>'number' = ${p.digits})` : Prisma.empty}
    OR doc.payload->>'regNumber' = ${p.q}
    OR doc.payload->>'code' = ${p.q}
  )`;
}

/**
 * Точная нога: полное совпадение title/номера/рег. номера/шифра или префикс.
 * Использует expression-индекс `search_documents_title_prefix_idx` и частичные
 * `text_pattern_ops`-индексы по `regNumber`/`code` (#1264, #1695).
 */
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
