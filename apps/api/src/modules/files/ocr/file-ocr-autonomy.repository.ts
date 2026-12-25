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
 * Приоритетные группы источников `file_usage_index`: обходим их поочерёдно
 * с ранней остановкой по `limit`, не сканируя сотни тысяч вложений чатов,
 * пока есть хвост писем, БЗ, задач или проектов (использует `file_usage_index_source_confidential_idx`).
 */
const SOURCE_PRIORITY_GROUPS: readonly (readonly string[])[] = [
  ['letter'],
  ['kb'],
  ['task', 'project'],
  ['direct_chat', 'group_chat', 'letter_chat'],
];

/**
 * Репозиторий фонового авто-добора хвостов OCR (`file_objects` + `file_usage_index` + `file_text_extracts`, #1899).
 * Инкапсулирует SQL-выборку строго в пределах таблиц модуля `files` (I3) по паттерну репозиториев.
 */
@Injectable()
export class FileOcrAutonomyRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Возвращает до `limit` неконфиденциальных файлов (`file_usage_index.confidential = false`)
   * без готового `file_text_extracts` или с реально зависшими `pending`-страницами старше 30 минут
   * (`ocr_error IS NULL`, исключая бесконечный цикл на `partial` с `failed`-страницами).
   * MIME-список строго синхронизирован с `OCR_IMAGE_MIMES` из `@nodus/contracts`.
   */
  async findCandidates(params: {
    maxFileBytes: number;
    maxInMemoryFileBytes?: number;
    allowedSources: readonly string[];
    limit: number;
  }): Promise<OcrAutonomyCandidate[]> {
    const { maxFileBytes, allowedSources, limit } = params;
    const maxNonPdfBytes = Math.min(maxFileBytes, params.maxInMemoryFileBytes ?? maxFileBytes);
    if (allowedSources.length === 0 || limit <= 0) return [];

    const allowedSet = new Set(allowedSources);
    const collected: OcrAutonomyCandidate[] = [];
    const seenIds = new Set<string>();

    for (const group of SOURCE_PRIORITY_GROUPS) {
      const activeGroup = group.filter((source) => allowedSet.has(source));
      if (activeGroup.length === 0) continue;
      const remaining = limit - collected.length;
      if (remaining <= 0) break;

      const rows = await this.prisma.$queryRaw<RawOcrCandidateRow[]>(Prisma.sql`
        SELECT f.id AS file_id, f.version, fui.source, fui.category
        FROM file_usage_index fui
        INNER JOIN file_objects f ON f.id = fui.file_id
        LEFT JOIN file_text_extracts fte ON fte.file_id = f.id AND fte.version = f.version
        WHERE fui.confidential = false
          AND fui.source = ANY(${activeGroup}::text[])
          AND f.deleted_at IS NULL
          AND f.derived_from IS NULL
          AND f.scan_status <> 'infected'
          AND f.size > 0
          AND (
            (
              (lower(split_part(f.mime, ';', 1)) = 'application/pdf' OR lower(f.name) ~ '\\.pdf$')
              AND f.size <= ${maxFileBytes}
            )
            OR (
              (
                lower(split_part(f.mime, ';', 1)) IN (
                  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                  'image/jpeg', 'image/png', 'image/webp', 'image/bmp',
                  'image/x-ms-bmp', 'image/tiff', 'image/heic', 'image/heif'
                )
                OR lower(f.name) ~ '\\.(docx|png|jpe?g|webp|tiff?|bmp|heic|heif)$'
              )
              AND f.size <= ${maxNonPdfBytes}
            )
          )
          AND (
            fte.id IS NULL
            OR (
              fte.ocr_error IS NULL
              AND fte.updated_at < NOW() - INTERVAL '30 minutes'
              AND (
                fte.ocr_status = 'pending'
                OR (
                  fte.ocr_status = 'partial'
                  AND EXISTS (
                    SELECT 1 FROM file_text_pages p
                    WHERE p.file_id = f.id AND p.version = f.version AND p.ocr_status = 'pending'
                  )
                )
              )
            )
          )
        ORDER BY
          CASE WHEN fui.category = 'image' THEN 1 ELSE 0 END ASC,
          f.created_at DESC
        LIMIT ${remaining}
      `);

      for (const row of rows) {
        if (seenIds.has(row.file_id)) continue;
        seenIds.add(row.file_id);
        collected.push({
          fileId: row.file_id,
          version: row.version,
          source: row.source,
          category: row.category,
        });
        if (collected.length >= limit) break;
      }
    }

    return collected;
  }
}
