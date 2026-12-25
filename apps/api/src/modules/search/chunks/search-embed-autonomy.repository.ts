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
  source_type: SearchSourceType;
  source_id: string;
}

/**
 * Репозиторий фонового авто-добора векторных чанков (`search_documents` / `search_chunks`, #1899).
 * Инкапсулирует SQL-выборку строго в таблицах модуля `search` (I3) по паттерну репозиториев.
 */
@Injectable()
export class SearchEmbedAutonomyRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Возвращает до `limit` неконфиденциальных и не исключённых из ИИ (`ai_excluded = false`)
   * документов без чанков текущей модели `embeddingModel` в порядке приоритета сущностей.
   */
  async findCandidates(embeddingModel: string, limit: number): Promise<EmbedAutonomyCandidate[]> {
    if (limit <= 0) return [];
    const rows = await this.prisma.$queryRaw<RawEmbedCandidateRow[]>(Prisma.sql`
      SELECT d.source_type, d.source_id
      FROM search_documents d
      WHERE d.confidential = false
        AND d.ai_excluded = false
        AND d.source_type <> 'message'
        AND NOT EXISTS (
          SELECT 1 FROM search_chunks sc
          WHERE sc.source_type = d.source_type
            AND sc.source_id = d.source_id
            AND sc.file_id IS NULL
            AND sc.embedding_model = ${embeddingModel}
        )
      ORDER BY
        CASE d.source_type
          WHEN 'kb_page' THEN 1
          WHEN 'letter' THEN 2
          WHEN 'project' THEN 3
          WHEN 'employee' THEN 4
          WHEN 'task' THEN 5
          WHEN 'project_node' THEN 6
          ELSE 7
        END ASC,
        d.source_updated_at DESC
      LIMIT ${limit}
    `);
    return rows.map((row) => ({
      sourceType: row.source_type,
      sourceId: row.source_id,
    }));
  }
}
