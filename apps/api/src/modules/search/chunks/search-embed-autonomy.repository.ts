import { Injectable } from '@nestjs/common';
import type { SearchSourceType } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';

/** Кандидат на фоновую векторизацию из проекции `search_documents` (#1899, #1861). */
export interface EmbedAutonomyCandidate {
  sourceType: SearchSourceType;
  sourceId: string;
}

interface RawEmbedCandidateRow {
  source_id: string;
}

/**
 * Приоритетный порядок типов сущностей для авто-добора векторов (`message` обрабатывается
 * отдельной эпизодной очередью). Поочерёдный запрос по `d.source_type = $type` использует
 * индекс `search_documents_scan_idx(source_type, source_updated_at, source_id)` с ранней остановкой.
 */
const EMBED_PRIORITY_TYPES: readonly SearchSourceType[] = [
  'kb_page',
  'letter',
  'project',
  'employee',
  'task',
  'project_node',
  'file',
];

/** Минимальная длина текста, согласованная с `MIN_MEANINGFUL_CHUNK_CHARS = 8` в `search-chunker.ts`. */
const MIN_EMBED_TEXT_CHARS = 8;

/**
 * Репозиторий фонового авто-добора векторных чанков (`search_documents` / `search_chunks`, #1899).
 * Инкапсулирует SQL-выборку строго в таблицах модуля `search` (I3) по паттерну репозиториев.
 */
@Injectable()
export class SearchEmbedAutonomyRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Возвращает до `limit` неконфиденциальных и не исключённых из ИИ (`ai_excluded = false`)
   * осмысленных (≥ 8 знаков) документов без чанков текущей модели `embeddingModel`.
   * Пропускает `excludeIdsByType`, чтобы редкие пустые Markdown-документы не вызывали starvation.
   */
  async findCandidates(
    embeddingModel: string,
    limit: number,
    excludeIdsByType?: ReadonlyMap<SearchSourceType, readonly string[]>,
  ): Promise<EmbedAutonomyCandidate[]> {
    if (limit <= 0) return [];
    const collected: EmbedAutonomyCandidate[] = [];

    for (const sourceType of EMBED_PRIORITY_TYPES) {
      const remaining = limit - collected.length;
      if (remaining <= 0) break;

      const excludedIds = excludeIdsByType?.get(sourceType) ?? [];
      const excludeClause =
        excludedIds.length > 0
          ? Prisma.sql`AND NOT (d.source_id = ANY(${[...excludedIds]}::uuid[]))`
          : Prisma.empty;

      // Для `kb_page` чанкер требует непустое тело (`body`); для остальных — осмысленный `title + body` ≥ 8 знаков.
      const meaningfulTextClause =
        sourceType === 'kb_page'
          ? Prisma.sql`AND char_length(btrim(d.body, E' \t\r\n')) >= ${MIN_EMBED_TEXT_CHARS}`
          : Prisma.sql`AND char_length(btrim(concat_ws(' ', d.title, d.body), E' \t\r\n')) >= ${MIN_EMBED_TEXT_CHARS}`;

      // Для `source_type = 'file'` с коротким именем и OCR чанки имеют `file_id = d.source_id`, а не `NULL`.
      const chunkFileMatch =
        sourceType === 'file'
          ? Prisma.sql`AND (sc.file_id IS NULL OR sc.file_id = d.source_id)`
          : Prisma.sql`AND sc.file_id IS NULL`;

      const rows = await this.prisma.$queryRaw<RawEmbedCandidateRow[]>(Prisma.sql`
        SELECT d.source_id
        FROM search_documents d
        WHERE d.source_type = ${sourceType}
          AND d.confidential = false
          AND d.ai_excluded = false
          ${meaningfulTextClause}
          ${excludeClause}
          AND NOT EXISTS (
            SELECT 1 FROM search_chunks sc
            WHERE sc.source_type = d.source_type
              AND sc.source_id = d.source_id
              ${chunkFileMatch}
              AND sc.embedding_model = ${embeddingModel}
          )
        ORDER BY d.source_updated_at DESC, d.source_id DESC
        LIMIT ${remaining}
      `);

      for (const row of rows) {
        collected.push({ sourceType, sourceId: row.source_id });
        if (collected.length >= limit) break;
      }
    }

    return collected;
  }
}
