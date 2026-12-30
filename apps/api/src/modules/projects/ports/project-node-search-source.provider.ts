import { Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { SYSTEM_FIELD_IDS, stripRichTextToPlain, systemFieldValue } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type {
  SearchScanCursor,
  SearchScanPage,
  SearchSourceDocument,
  SearchSourceProvider,
} from '../../../core/ports/search-source.port.js';
import {
  asCustomFieldValues,
  extractSearchableAttrsViaModuleRef,
} from '../../custom-fields/ports/custom-field-registry.port.js';

/** Поля папки структуры проекта, нужные для построения поискового документа. */
const projectNodeSelect = {
  id: true,
  projectId: true,
  name: true,
  description: true,
  code: true,
  customFields: true,
  createdAt: true,
  updatedAt: true,
  project: { select: { status: true, visibility: true, updatedAt: true } },
  kind: { select: { name: true, icon: true, color: true } },
} as const;

type ProjectNodeSearchRow = Prisma.ProjectNodeGetPayload<{ select: typeof projectNodeSelect }>;

/**
 * Провайдер источника «папка структуры проекта» (`project_node`, #1395).
 *
 * Индексирует название папки, код (`SYSTEM_FIELD_IDS.nodeCode` с фолбэком на колонку `code`)
 * и безопасные кастомные атрибуты (белый список не-ссылочных типов).
 * Видимость совпадает с проектом (`aclKind: 'project'`, `projectId: row.projectId`).
 * Папки архивных проектов отдаются как tombstone (не засоряют поиск и `++`-упоминания).
 */
@Injectable()
export class ProjectNodeSearchSourceProvider implements SearchSourceProvider {
  readonly searchSourceType = 'project_node' as const;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  async load(ids: string[]): Promise<SearchSourceDocument[]> {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return [];
    const rows = await this.prisma.projectNode.findMany({
      where: { id: { in: uniqueIds } },
      select: projectNodeSelect,
    });
    const docs = await this.toDocuments(rows);
    const foundIds = new Set(rows.map((row) => row.id));
    for (const id of uniqueIds) {
      if (!foundIds.has(id)) {
        docs.push({ type: 'project_node', id, deleted: true, sourceUpdatedAt: new Date() });
      }
    }
    return docs;
  }

  /** Потоково обходит папки проекта `projectId` пачками по 200 без пиков RAM (W11-08, #1709). */
  async forEachByProject(
    projectId: string,
    onBatch: (docs: SearchSourceDocument[]) => Promise<void>,
  ): Promise<void> {
    const PAGE = 200;
    let afterId: string | null = null;
    for (;;) {
      const rows: ProjectNodeSearchRow[] = await this.prisma.projectNode.findMany({
        where: afterId ? { projectId, id: { gt: afterId } } : { projectId },
        orderBy: { id: 'asc' },
        take: PAGE,
        select: projectNodeSelect,
      });
      if (rows.length === 0) break;
      await onBatch(await this.toDocuments(rows));
      if (rows.length < PAGE) break;
      afterId = rows[rows.length - 1]!.id;
    }
  }

  /** Переиндексация всех папок проекта при его архивации/разархивации (#1395). */
  async loadByProject(projectId: string): Promise<SearchSourceDocument[]> {
    const docs: SearchSourceDocument[] = [];
    await this.forEachByProject(projectId, async (batch) => {
      docs.push(...batch);
    });
    return docs;
  }

  async scan(after: SearchScanCursor | null, limit: number): Promise<SearchScanPage> {
    const rows = await this.prisma.projectNode.findMany({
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
      select: projectNodeSelect,
    });
    const last = rows[rows.length - 1];
    return {
      rows: await this.toDocuments(rows),
      next: rows.length === limit && last ? { sourceUpdatedAt: last.updatedAt, id: last.id } : null,
    };
  }

  /** Конвертирует строки папок в документы проекции или tombstones с батчевым чтением безопасных атрибутов. */
  private async toDocuments(
    rows: readonly ProjectNodeSearchRow[],
  ): Promise<SearchSourceDocument[]> {
    if (rows.length === 0) return [];
    const activeIndices: number[] = [];
    const activeValues: unknown[] = [];
    rows.forEach((row, index) => {
      if (row.project.status !== 'archived') {
        activeIndices.push(index);
        activeValues.push(row.customFields);
      }
    });
    const extracted = await extractSearchableAttrsViaModuleRef(this.moduleRef, activeValues);
    const attrsByIndex = new Map(activeIndices.map((rowIdx, i) => [rowIdx, extracted[i]!]));

    return rows.map((row, index) => {
      // Учитываем `project.updatedAt`, чтобы разархивация проекта перевешивала старый tombstone папки (#1709).
      const effectiveUpdatedAt =
        row.project.updatedAt && row.project.updatedAt.getTime() > row.updatedAt.getTime()
          ? row.project.updatedAt
          : row.updatedAt;
      if (row.project.status === 'archived') {
        return {
          type: 'project_node',
          id: row.id,
          deleted: true,
          sourceUpdatedAt: effectiveUpdatedAt,
        };
      }
      const cf = asCustomFieldValues(row.customFields);
      const attrCode = systemFieldValue(cf, SYSTEM_FIELD_IDS.nodeCode);
      const effectiveCode =
        typeof attrCode === 'string' && attrCode.trim() !== ''
          ? attrCode.trim()
          : (row.code ?? null);
      const extractedAttrs = attrsByIndex.get(index) ?? { keywords: '', attrs: [] };
      const keywords = [effectiveCode, extractedAttrs.keywords].filter(Boolean).join(' ');

      return {
        type: 'project_node',
        id: row.id,
        title: row.name,
        body: stripRichTextToPlain(row.description ?? ''),
        keywords,
        projectId: row.projectId,
        conversationId: null,
        counterpartyId: null,
        authorId: null,
        participantIds: [],
        // Папки секретного проекта не векторизуются и не уходят в облачный LLM-ассистент (ADR-0032, I11).
        confidential: row.project.visibility === 'secret',
        registered: true,
        aclKind: 'project',
        payload: {
          projectId: row.projectId,
          code: effectiveCode,
          kindName: row.kind?.name ?? null,
          kindIcon: row.kind?.icon ?? null,
          kindColor: row.kind?.color ?? null,
          ...(extractedAttrs.attrs.length > 0 ? { attrs: extractedAttrs.attrs } : {}),
        },
        sourceCreatedAt: row.createdAt,
        sourceUpdatedAt: effectiveUpdatedAt,
      };
    });
  }
}
