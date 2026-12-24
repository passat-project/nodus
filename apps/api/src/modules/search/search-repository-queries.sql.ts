import type { EntityMentionKind, SearchSourceType } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';

/** Видимый текущему пользователю родительский контекст файла для гидрации выдачи (#1833). */
export interface VisibleFileContextRow {
  file_id: string;
  source_type: 'task' | 'letter' | 'message' | 'kb_page';
  source_id: string;
  title: string;
  project_id: string | null;
  space_id: string | null;
  conversation_id: string | null;
  payload: Record<string, unknown>;
}

/**
 * Строит SQL для батчевого выбора по одному лучшему ВИДИМОМУ пользователю родительскому документу
 * (`letter > task > kb_page > message`) для каждого файла выдачи (#1833).
 * Строго фильтрует `parent` по `parentVisibility`, исключая утечку названий закрытых сущностей.
 */
export function buildVisibleFileContextsSql(
  fileIds: readonly string[],
  parentVisibility: Prisma.Sql,
  allowedParentTypes: readonly ('task' | 'letter' | 'message' | 'kb_page')[],
  opts?: {
    projectId?: string;
    excludeConfidential?: boolean;
    secretProjectIds?: readonly string[];
  },
): Prisma.Sql {
  const projectFilter = opts?.projectId
    ? Prisma.sql`AND parent.project_id = ${opts.projectId}::uuid`
    : Prisma.empty;
  const confidentialFilter = opts?.excludeConfidential
    ? Prisma.sql`AND parent.confidential = false AND parent.ai_excluded = false ${
        opts.secretProjectIds && opts.secretProjectIds.length > 0
          ? Prisma.sql`AND (parent.project_id IS NULL OR parent.project_id <> ALL(${[...opts.secretProjectIds]}::uuid[]))`
          : Prisma.empty
      }`
    : Prisma.empty;
  return Prisma.sql`
    SELECT DISTINCT ON (sdf.file_id)
           sdf.file_id,
           parent.source_type,
           parent.source_id,
           parent.title,
           parent.project_id,
           parent.space_id,
           parent.conversation_id,
           parent.payload
    FROM search_document_files sdf
    JOIN search_documents parent
      ON parent.source_type = sdf.source_type
     AND parent.source_id = sdf.source_id
    WHERE sdf.file_id = ANY(${[...fileIds]}::uuid[])
      AND parent.source_type = ANY(${[...allowedParentTypes]}::text[])
      ${projectFilter}
      ${confidentialFilter}
      AND ${parentVisibility}
    ORDER BY sdf.file_id ASC,
             CASE parent.source_type
               WHEN 'letter' THEN 1
               WHEN 'task' THEN 2
               WHEN 'kb_page' THEN 3
               ELSE 4
             END ASC,
             parent.source_created_at DESC,
             parent.source_id ASC
  `;
}

/** Фильтрует доступные пользователю типы до допустимых родительских типов файлов. */
export function filterFileParentTypes(
  enabledTypes?: readonly SearchSourceType[],
): ('task' | 'letter' | 'message' | 'kb_page')[] {
  return (enabledTypes ?? (['letter', 'task', 'kb_page', 'message'] as const)).filter(
    (type): type is 'task' | 'letter' | 'message' | 'kb_page' =>
      type === 'task' || type === 'letter' || type === 'message' || type === 'kb_page',
  );
}

/**
 * Строит единую SQL-ветку видимости файла (`acl_kind = 'file'`) через `search_document_files`
 * с опциональным фильтром проекта и `excludeConfidential`/`secretProjectIds` (#1833).
 */
export function buildFileVisibilityBranchSql(opts: {
  parentTypes: readonly ('task' | 'letter' | 'message' | 'kb_page')[];
  parentSql: Prisma.Sql;
  projectId?: string;
  excludeConfidential: boolean;
  secretProjectIds?: readonly string[];
}): Prisma.Sql {
  const projectFilter = opts.projectId
    ? Prisma.sql`AND parent.project_id = ${opts.projectId}::uuid`
    : Prisma.empty;
  const secretFilter =
    opts.secretProjectIds && opts.secretProjectIds.length > 0
      ? Prisma.sql`AND (parent.project_id IS NULL OR parent.project_id <> ALL(${[...opts.secretProjectIds]}::uuid[]))`
      : Prisma.empty;
  const confidentialFilter = opts.excludeConfidential
    ? Prisma.sql`AND parent.confidential = false AND parent.ai_excluded = false ${secretFilter}`
    : Prisma.empty;
  return Prisma.sql`(
    doc.acl_kind = 'file'
    AND EXISTS (
      SELECT 1
      FROM search_document_files sdf
      JOIN search_documents parent
        ON parent.source_type = sdf.source_type
       AND parent.source_id = sdf.source_id
      WHERE sdf.file_id = doc.source_id
        AND parent.source_type = ANY(${[...opts.parentTypes]}::text[])
        ${projectFilter}
        ${confidentialFilter}
        AND ${opts.parentSql}
    )
  )`;
}

/**
 * Строит SQL для свежих подсказок (≤ 4 на каждый доступный тип сущности) поповера `++`/`@@`
 * и окна «Ссылка» (#1395).
 */
export function buildMentionSuggestionsSql(opts: {
  visibility: Prisma.Sql;
  enabledTypes: readonly EntityMentionKind[];
  projectId: string | null;
  onlyProject?: boolean;
}): Prisma.Sql {
  return Prisma.sql`
    WITH ranked AS (
      SELECT
        doc.source_type,
        doc.source_id,
        doc.title,
        doc.body,
        doc.payload,
        doc.source_created_at,
        doc.author_id,
        doc.participant_ids,
        ROW_NUMBER() OVER (
          PARTITION BY doc.source_type
          ORDER BY
            ${
              opts.projectId
                ? Prisma.sql`(doc.project_id = ${opts.projectId}::uuid) DESC NULLS LAST,`
                : Prisma.empty
            }
            doc.source_updated_at DESC,
            doc.source_id ASC
        ) AS rn
      FROM search_documents doc
      WHERE doc.source_type = ANY(${[...opts.enabledTypes]}::text[])
        ${
          opts.onlyProject && opts.projectId
            ? Prisma.sql`AND doc.project_id = ${opts.projectId}::uuid`
            : Prisma.empty
        }
        AND ${opts.visibility}
    )
    SELECT
      source_type,
      source_id,
      title,
      body,
      payload,
      source_created_at,
      author_id,
      participant_ids,
      100000::int AS score_int,
      true AS exact_leg,
      false AS fts_leg,
      false AS trgm_leg,
      false AS cp_leg,
      false AS title_hit,
      false AS body_hit,
      false AS number_hit,
      false AS recent_hit,
      ''::text AS body_headline
    FROM ranked
    WHERE rn <= 4
    ORDER BY source_type ASC, rn ASC
  `;
}
