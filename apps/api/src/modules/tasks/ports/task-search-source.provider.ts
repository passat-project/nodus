import { Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { stripRichTextToPlain } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type {
  SearchScanCursor,
  SearchScanPage,
  SearchSourceDocument,
  SearchSourceProvider,
} from '../../../core/ports/search-source.port.js';
import {
  extractSearchableAttrsViaModuleRef,
  type SearchableCustomAttrsResult,
} from '../../custom-fields/ports/custom-field-registry.port.js';

const taskSelect = {
  id: true,
  number: true,
  typeId: true,
  title: true,
  description: true,
  projectId: true,
  creatorId: true,
  assigneeId: true,
  deadline: true,
  confidential: true,
  customFields: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
  participants: { select: { userId: true } },
} as const;

type TaskRow = Prisma.TaskGetPayload<{ select: typeof taskSelect }>;

/**
 * Провайдер источника «задача» (#952, Р5): модуль tasks — владелец данных,
 * поиск читает только эту строку проекции. Семантика полей — Р1:
 * автор — постановщик, участники — постановщик + ответственный + все роли
 * (наблюдатели и соисполнители) + сбор отметок не нужен (это видимость
 * решающего, а не участие).
 *
 * Мягко удалённая задача — tombstone: строка индекса удаляется, карточка
 * открывается только «была видима»-плашкой вне поиска.
 */
@Injectable()
export class TaskSearchSourceProvider implements SearchSourceProvider {
  readonly searchSourceType = 'task' as const;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  async load(ids: string[]): Promise<SearchSourceDocument[]> {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return [];
    const rows = await this.prisma.task.findMany({
      where: { id: { in: uniqueIds } },
      select: taskSelect,
    });
    const docs = await this.toDocuments(rows);
    const foundIds = new Set(rows.map((row) => row.id));
    for (const id of uniqueIds) {
      if (!foundIds.has(id)) {
        docs.push({ type: 'task', id, deleted: true, sourceUpdatedAt: new Date() });
      }
    }
    return docs;
  }

  async scan(after: SearchScanCursor | null, limit: number): Promise<SearchScanPage> {
    const rows = await this.prisma.task.findMany({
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
      select: taskSelect,
    });
    const last = rows[rows.length - 1];
    return {
      rows: await this.toDocuments(rows),
      next: rows.length === limit && last ? { sourceUpdatedAt: last.updatedAt, id: last.id } : null,
    };
  }

  /** Конвертирует задачи в документы проекции с батчевым извлечением безопасных кастомных атрибутов (#1395). */
  private async toDocuments(rows: readonly TaskRow[]): Promise<SearchSourceDocument[]> {
    const activeIndices: number[] = [];
    const activeValues: unknown[] = [];
    rows.forEach((row, index) => {
      if (row.deletedAt === null) {
        activeIndices.push(index);
        activeValues.push(row.customFields);
      }
    });
    const extracted = await extractSearchableAttrsViaModuleRef(this.moduleRef, activeValues);
    const attrsByIndex = new Map(activeIndices.map((rowIdx, i) => [rowIdx, extracted[i]!]));
    return rows.map((row, index) => toDocument(row, attrsByIndex.get(index)));
  }
}

function toDocument(
  row: TaskRow,
  extractedAttrs?: SearchableCustomAttrsResult,
): SearchSourceDocument {
  if (row.deletedAt !== null) {
    return {
      type: 'task',
      id: row.id,
      deleted: true,
      sourceUpdatedAt: row.deletedAt,
    };
  }
  const keywords = [`ПП-${row.number}`, extractedAttrs?.keywords].filter(Boolean).join(' ');
  return {
    type: 'task',
    id: row.id,
    title: row.title,
    body: stripRichTextToPlain(row.description),
    keywords,
    projectId: row.projectId,
    conversationId: null,
    counterpartyId: null,
    authorId: row.creatorId,
    participantIds: [
      ...new Set([row.creatorId, row.assigneeId, ...row.participants.map((p) => p.userId)]),
    ],
    confidential: row.confidential,
    registered: true,
    aclKind: 'task',
    payload: {
      number: row.number,
      typeId: row.typeId,
      deadline: row.deadline?.toISOString() ?? null,
      projectId: row.projectId,
      ...(extractedAttrs && extractedAttrs.attrs.length > 0 ? { attrs: extractedAttrs.attrs } : {}),
    },
    sourceCreatedAt: row.createdAt,
    sourceUpdatedAt: row.updatedAt,
  };
}
