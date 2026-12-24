import { Inject, Injectable, Optional } from '@nestjs/common';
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
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { loadSecretProjectIdsFailClosed } from '../attachments/task-attachments-privacy.helper.js';

const taskSelect = {
  id: true,
  number: true,
  typeId: true,
  systemState: true,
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
  attachments: { where: { detachedAt: null }, select: { fileId: true } },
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
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  /** Потоково обходит все задачи указанного проекта пачками по 200 (каскад смены `visibility`, W11-01/W11-08). */
  async forEachByProject(
    projectId: string,
    onBatch: (docs: SearchSourceDocument[]) => Promise<void>,
  ): Promise<void> {
    const PAGE = 200;
    let afterId: string | null = null;
    for (;;) {
      const rows: TaskRow[] = await this.prisma.task.findMany({
        where: afterId ? { projectId, id: { gt: afterId } } : { projectId },
        orderBy: { id: 'asc' },
        take: PAGE,
        select: taskSelect,
      });
      if (rows.length === 0) break;
      await onBatch(await this.toDocuments(rows));
      if (rows.length < PAGE) break;
      afterId = rows[rows.length - 1]!.id;
    }
  }

  /** Переиндексация задач, к которым прикреплён файл (для синхронизации связей `search_document_files`, #1833). */
  async loadByFile(fileId: string): Promise<SearchSourceDocument[]> {
    const rows = await this.prisma.task.findMany({
      where: { attachments: { some: { fileId, detachedAt: null } } },
      select: taskSelect,
    });
    return this.toDocuments(rows);
  }

  /** Возвращает документы всех задач указанного проекта. */
  async loadByProject(projectId: string): Promise<SearchSourceDocument[]> {
    const docs: SearchSourceDocument[] = [];
    await this.forEachByProject(projectId, async (batch) => {
      docs.push(...batch);
    });
    return docs;
  }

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

  /** Конвертирует задачи в документы проекции с батчевым извлечением безопасных кастомных атрибутов (#1395) и флагом `aiExcluded` (#1709). */
  private async toDocuments(rows: readonly TaskRow[]): Promise<SearchSourceDocument[]> {
    const activeIndices: number[] = [];
    const activeValues: unknown[] = [];
    const activeProjectIds: (string | null)[] = [];
    rows.forEach((row, index) => {
      if (row.deletedAt === null) {
        activeIndices.push(index);
        activeValues.push(row.customFields);
        activeProjectIds.push(row.projectId);
      }
    });
    const uniqueProjectIds = [
      ...new Set(activeProjectIds.filter((id): id is string => id !== null)),
    ];
    const [extracted, secretProjectIds, projectCodeById] = await Promise.all([
      extractSearchableAttrsViaModuleRef(this.moduleRef, activeValues),
      loadSecretProjectIdsFailClosed(this.projects, activeProjectIds),
      loadProjectCodes(this.projects, uniqueProjectIds),
    ]);
    const attrsByIndex = new Map(activeIndices.map((rowIdx, i) => [rowIdx, extracted[i]!]));
    return rows.map((row, index) =>
      toDocument(row, attrsByIndex.get(index), secretProjectIds, projectCodeById),
    );
  }
}

/** Батчем загружает эффективные шифры проектов для индексации задач по шифру проекта (#1774). */
async function loadProjectCodes(
  projects: ProjectReader | undefined,
  projectIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (!projects?.refs || projectIds.length === 0) return new Map();
  const refs = await projects.refs(projectIds);
  const map = new Map<string, string>();
  for (const ref of refs) {
    if (ref.code) map.set(ref.id, ref.code);
  }
  return map;
}

function toDocument(
  row: TaskRow,
  extractedAttrs?: SearchableCustomAttrsResult,
  secretProjectIds?: ReadonlySet<string>,
  projectCodeById?: ReadonlyMap<string, string>,
): SearchSourceDocument {
  if (row.deletedAt !== null) {
    return {
      type: 'task',
      id: row.id,
      deleted: true,
      sourceUpdatedAt: row.deletedAt,
    };
  }
  const isSecretProject = row.projectId !== null && Boolean(secretProjectIds?.has(row.projectId));
  // Для задач закрытых проектов не индексируем шифр проекта: иначе внешний участник
  // задачи сможет подобрать шифр закрытого проекта через prefix-поиск (#1794).
  const projectCode =
    !isSecretProject && row.projectId ? (projectCodeById?.get(row.projectId) ?? null) : null;
  const keywords = [`ПП-${row.number}`, projectCode, extractedAttrs?.keywords]
    .filter(Boolean)
    .join(' ');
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
    linkedFileIds: [...new Set((row.attachments ?? []).map((attachment) => attachment.fileId))],
    // Не перегружаем `confidential` секретным проектом, чтобы участники видели задачи в `mode=instant`;
    // исключение из векторов/реранкера/ИИ идёт через отдельный флаг `aiExcluded` (W11-01, #1709).
    confidential: row.confidential,
    aiExcluded: row.confidential || isSecretProject,
    registered: true,
    aclKind: 'task',
    payload: {
      number: row.number,
      typeId: row.typeId,
      systemState: row.systemState,
      deadline: row.deadline?.toISOString() ?? null,
      projectId: row.projectId,
      // Пробрасываем шифр родительского проекта в `payload.code` для быстрого поиска задач
      // по шифру через частичный B-tree индекс `search_documents_code_lower_prefix_idx` (#1774).
      ...(projectCode ? { code: projectCode } : {}),
      ...(extractedAttrs && extractedAttrs.attrs.length > 0 ? { attrs: extractedAttrs.attrs } : {}),
    },
    sourceCreatedAt: row.createdAt,
    sourceUpdatedAt: row.updatedAt,
  };
}
