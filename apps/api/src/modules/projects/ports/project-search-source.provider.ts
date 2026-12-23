import { Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { stripRichTextToPlain } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type {
  SearchScanCursor,
  SearchScanPage,
  SearchSourceDocument,
  SearchSourceProvider,
} from '../../../core/ports/search-source.port.js';
import { extractSearchableAttrsViaModuleRef } from '../../custom-fields/ports/custom-field-registry.port.js';
import { codeOf } from '../project-legacy-fields.js';
import { ProjectReaderProvider } from './project-reader.provider.js';

const projectSelect = {
  id: true,
  name: true,
  description: true,
  status: true,
  visibility: true,
  customFields: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Провайдер источника «проект» (#952, Р5): имя + описание + шифр. Шифр —
 * атрибут «Шифр» (Р9 #631), его эффективное значение считает тот же путь,
 * что журнал (`ProjectReaderProvider.refs` → формулы типа) — колонка `code`
 * заморожена и не читается (F4).
 *
 * Архивный проект — tombstone: поиск не ведёт в замороженную карточку.
 */
@Injectable()
export class ProjectSearchSourceProvider implements SearchSourceProvider {
  readonly searchSourceType = 'project' as const;

  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: ProjectReaderProvider,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  async load(ids: string[]): Promise<SearchSourceDocument[]> {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return [];
    const rows = await this.prisma.project.findMany({
      where: { id: { in: uniqueIds } },
      select: projectSelect,
    });
    const docs = await this.toDocuments(rows);
    const foundIds = new Set(rows.map((row) => row.id));
    for (const id of uniqueIds) {
      if (!foundIds.has(id)) {
        docs.push({ type: 'project', id, deleted: true, sourceUpdatedAt: new Date() });
      }
    }
    return docs;
  }

  async scan(after: SearchScanCursor | null, limit: number): Promise<SearchScanPage> {
    const rows = await this.prisma.project.findMany({
      where: after
        ? {
            OR: [
              { updatedAt: { gt: after.sourceUpdatedAt } },
              { updatedAt: after.sourceUpdatedAt, id: { gt: after.id } },
            ],
          }
        : {},
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      take: limit,
      select: projectSelect,
    });
    const last = rows[rows.length - 1];
    return {
      rows: await this.toDocuments(rows),
      next: rows.length === limit && last ? { sourceUpdatedAt: last.updatedAt, id: last.id } : null,
    };
  }

  private async toDocuments(
    rows: ReadonlyArray<{
      id: string;
      name: string;
      description: string;
      status: string;
      visibility: string;
      customFields: unknown;
      createdAt: Date;
      updatedAt: Date;
    }>,
  ): Promise<SearchSourceDocument[]> {
    const activeIndices: number[] = [];
    const activeValues: unknown[] = [];
    rows.forEach((row, index) => {
      if (row.status !== 'archived') {
        activeIndices.push(index);
        activeValues.push(row.customFields);
      }
    });
    const [refRows, extracted] = await Promise.all([
      this.reader.refs(rows.map((row) => row.id)),
      extractSearchableAttrsViaModuleRef(this.moduleRef, activeValues),
    ]);
    const codes = new Map(refRows.map((r) => [r.id, r.code]));
    const attrsByIndex = new Map(activeIndices.map((rowIdx, i) => [rowIdx, extracted[i]!]));

    return rows.map((row, index) => {
      if (row.status === 'archived') {
        return { type: 'project', id: row.id, deleted: true, sourceUpdatedAt: row.updatedAt };
      }
      // Эффективный шифр из `reader.refs` (с учётом формул типа) с fallback на системный атрибут
      // `SYSTEM_FIELD_IDS.projectCode` из `row.customFields`, чтобы `payload.code` не оставался пустым (#1774).
      const code = codes.has(row.id) ? (codes.get(row.id) ?? null) : codeOf(row.customFields);
      const extractedAttrs = attrsByIndex.get(index) ?? { keywords: '', attrs: [] };
      const keywords = [code, extractedAttrs.keywords].filter(Boolean).join(' ');
      return {
        type: 'project',
        id: row.id,
        title: row.name,
        body: stripRichTextToPlain(row.description),
        keywords,
        projectId: row.id,
        conversationId: null,
        counterpartyId: null,
        authorId: null,
        participantIds: [],
        // Секретный проект не векторизуется и не уходит в облачный LLM-ассистент (ADR-0032, I11).
        confidential: row.visibility === 'secret',
        registered: true,
        aclKind: 'project',
        payload: {
          code,
          status: row.status,
          ...(extractedAttrs.attrs.length > 0 ? { attrs: extractedAttrs.attrs } : {}),
        },
        sourceCreatedAt: row.createdAt,
        sourceUpdatedAt: row.updatedAt,
      };
    });
  }
}
