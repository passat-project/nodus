import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';

/** Строка-кандидат для автономного добора OCR из таблиц модуля `files` (#1899). */
export interface OcrAutonomyCandidate {
  fileId: string;
  version: number;
  source: string;
  category: string;
}

interface RawOcrCandidateRow {
  file_id: string;
  version: number;
  source: string;
  category: string;
}

/**
 * Репозиторий фонового авто-добора хвостов OCR (`file_objects` + `file_usage_index` + `file_text_extracts`, #1899).
 * Инкапсулирует SQL-выборку строго в пределах таблиц модуля `files` (I3) по паттерну репозиториев.
 */
@Injectable()
export class FileOcrAutonomyRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Возвращает до `limit` неконфиденциальных файлов (`file_usage_index.confidential = false`)
   * без готового `file_text_extracts` или зависших в `pending`/`partial` дольше 30 минут,
   * в порядке бизнес-приоритета (`letter` → `kb` → `task`/`project` → `chat_doc` → `chat_image`).
   */
  async findCandidates(params: {
    maxFileBytes: number;
    allowedSources: readonly string[];
    limit: number;
  }): Promise<OcrAutonomyCandidate[]> {
    const { maxFileBytes, allowedSources, limit } = params;
    if (allowedSources.length === 0 || limit <= 0) return [];
    const rows = await this.prisma.$queryRaw<RawOcrCandidateRow[]>(Prisma.sql`
      SELECT f.id AS file_id, f.version, fui.source, fui.category
      FROM file_objects f
      INNER JOIN file_usage_index fui ON fui.file_id = f.id
      LEFT JOIN file_text_extracts fte ON fte.file_id = f.id AND fte.version = f.version
      WHERE f.deleted_at IS NULL
        AND f.derived_from IS NULL
        AND f.scan_status <> 'infected'
        AND f.size > 0
        AND f.size <= ${maxFileBytes}
        AND fui.confidential = false
        AND fui.source = ANY(${[...allowedSources]}::text[])
        AND (
          lower(f.mime) IN (
            'application/pdf',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'image/png', 'image/jpeg', 'image/jpg', 'image/webp',
            'image/tiff', 'image/x-tiff', 'image/bmp', 'image/x-ms-bmp',
            'image/heic', 'image/heif'
          )
          OR lower(f.name) ~ '\\.(pdf|docx|png|jpe?g|webp|tiff?|bmp|heic|heif)$'
        )
        AND (
          fte.id IS NULL
          OR (
            fte.ocr_status IN ('pending', 'partial')
            AND fte.updated_at < NOW() - INTERVAL '30 minutes'
          )
        )
      ORDER BY
        CASE fui.source
          WHEN 'letter' THEN 1
          WHEN 'kb' THEN 2
          WHEN 'task' THEN 3
          WHEN 'project' THEN 3
          ELSE CASE WHEN fui.category = 'image' THEN 5 ELSE 4 END
        END ASC,
        f.created_at DESC
      LIMIT ${limit}
    `);
    return rows.map((row) => ({
      fileId: row.file_id,
      version: row.version,
      source: row.source,
      category: row.category,
    }));
  }
}
