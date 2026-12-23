import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../core/database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

/** Срез правил доступа корпоративной базы для расчёта прав. */
export interface KbSpaceAccessRuleRow {
  id: string;
  subjectKind: string;
  subjectId: string;
  level: string;
}

/** Минимальные поля базы знаний, необходимые для вычисления прав доступа. */
export interface KbSpaceAccessRecord {
  id: string;
  kind: string;
  projectId: string | null;
  name: string;
  readMode: string;
  editMode: string;
  projectEditMode: string;
  curatorId: string | null;
  isSystem: boolean;
  createdById: string;
  archivedAt: Date | null;
  accessRules: KbSpaceAccessRuleRow[];
}

/** Запись привязки файла к странице с данными её базы знаний для FileAccessContributor. */
export interface KbFilePageBinding {
  pageId: string;
  status: string;
  authorId: string;
  space: KbSpaceAccessRecord;
}

/** Выборка полей базы знаний с правилами доступа для проверок прав. */
export const kbSpaceAccessSelect = {
  id: true,
  kind: true,
  projectId: true,
  name: true,
  readMode: true,
  editMode: true,
  projectEditMode: true,
  curatorId: true,
  isSystem: true,
  createdById: true,
  archivedAt: true,
  accessRules: {
    select: { id: true, subjectKind: true, subjectId: true, level: true },
  },
} as const;

/**
 * Репозиторий данных для расчёта прав модуля «База знаний» (#1208).
 * Выделен отдельно, чтобы `KbAccessCoreModule`, `KbPortsModule` и `KbFileAccessModule`
 * оставались лёгкими и не тянули контроллеры и сервисы всего модуля.
 */
@Injectable()
export class KbAccessRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Загружает базу знаний по ID вместе с правилами доступа. */
  async findSpaceForAccess(
    spaceId: string,
    tx?: TransactionClient,
  ): Promise<KbSpaceAccessRecord | null> {
    return (tx ?? this.prisma).kbSpace.findUnique({
      where: { id: spaceId },
      select: kbSpaceAccessSelect,
    });
  }

  /** Возвращает все активные (неархивные) базы знаний с правилами доступа для pre-filter поиска. */
  async findActiveSpacesForAccess(): Promise<KbSpaceAccessRecord[]> {
    return this.prisma.kbSpace.findMany({
      where: { archivedAt: null },
      select: kbSpaceAccessSelect,
    });
  }

  /** Краткие метаданные баз знаний по списку ID (для гидратации карточек поиска). */
  async findSpaceMetaByIds(
    ids: readonly string[],
  ): Promise<{ id: string; name: string; kind: string; projectId: string | null }[]> {
    if (ids.length === 0) return [];
    return this.prisma.kbSpace.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, name: true, kind: true, projectId: true },
    });
  }

  /**
   * Находит все привязки файла `fileId` к страницам БЗ вместе с контекстом базы знаний.
   * Пустой массив означает, что файл не относится к модулю БЗ.
   */
  async findPageBindingsByFileId(
    fileId: string,
    tx?: TransactionClient,
  ): Promise<KbFilePageBinding[]> {
    const byFile = await this.findPageBindingsByFileIds([fileId], tx);
    return byFile.get(fileId) ?? [];
  }

  /**
   * Батчево находит привязки пачки `fileIds` к страницам БЗ (без N+1, ADR-0050, #1709).
   */
  async findPageBindingsByFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, KbFilePageBinding[]>> {
    const result = new Map<string, KbFilePageBinding[]>();
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return result;
    const rows = await (tx ?? this.prisma).kbPageFile.findMany({
      where: { fileId: { in: unique } },
      select: {
        fileId: true,
        page: {
          select: {
            id: true,
            status: true,
            authorId: true,
            space: { select: kbSpaceAccessSelect },
          },
        },
      },
    });
    for (const row of rows) {
      const list = result.get(row.fileId) ?? [];
      list.push({
        pageId: row.page.id,
        status: row.page.status,
        authorId: row.page.authorId,
        space: row.page.space,
      });
      result.set(row.fileId, list);
    }
    return result;
  }

  /** Возвращает уникальные `fileId` всех вложений проектных БЗ указанного проекта (ADR-0050, #1709). */
  async findFileIdsByProjectId(projectId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).$queryRaw<{ fileId: string }[]>(Prisma.sql`
      SELECT DISTINCT pf.file_id AS "fileId"
      FROM kb_page_files pf
      JOIN kb_pages p ON p.id = pf.page_id
      JOIN kb_spaces s ON s.id = p.space_id
      WHERE s.project_id = ${projectId}::uuid
    `);
    return rows.map((row) => row.fileId);
  }

  /** Возвращает уникальные `fileId` всех вложений указанной базы знаний (ADR-0050, #1709). */
  async findFileIdsBySpaceId(spaceId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).$queryRaw<{ fileId: string }[]>(Prisma.sql`
      SELECT DISTINCT pf.file_id AS "fileId"
      FROM kb_page_files pf
      JOIN kb_pages p ON p.id = pf.page_id
      WHERE p.space_id = ${spaceId}::uuid
    `);
    return rows.map((row) => row.fileId);
  }

  /** Возвращает уникальные `fileId` страницы и всех её потомков по `parent_id` (ADR-0050, #1709). */
  async findFileIdsByPageSubtree(pageId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).$queryRaw<{ fileId: string }[]>(Prisma.sql`
      WITH RECURSIVE subtree(id, depth, visited) AS (
        SELECT p.id, 0, ARRAY[p.id]
        FROM kb_pages p
        WHERE p.id = ${pageId}::uuid
        UNION ALL
        SELECT c.id, s.depth + 1, s.visited || c.id
        FROM kb_pages c
        JOIN subtree s ON c.parent_id = s.id
        WHERE s.depth < 32 AND NOT (c.id = ANY(s.visited))
      )
      SELECT DISTINCT pf.file_id AS "fileId"
      FROM kb_page_files pf
      JOIN subtree s ON s.id = pf.page_id
    `);
    return rows.map((row) => row.fileId);
  }

  /** Возвращает статус страницы БЗ по `id` (`null`, если удалена, #1709). */
  async findPageStatusById(pageId: string, tx?: TransactionClient): Promise<string | null> {
    const row = await (tx ?? this.prisma).kbPage.findUnique({
      where: { id: pageId },
      select: { status: true },
    });
    return row?.status ?? null;
  }

  /**
   * Загружает цепочки предков (без самого узла) для пачки страниц одним рекурсивным CTE.
   * Используется `KbFileAccessContributor`, чтобы вложения опубликованных статей под
   * черновым или архивным родителем оставались недоступны читателю без `canEdit`.
   */
  async findPageAncestorsByIds(
    pageIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, { id: string; status: string; authorId: string }[]>> {
    const result = new Map<string, { id: string; status: string; authorId: string }[]>();
    const uniqueIds = [...new Set(pageIds)];
    if (uniqueIds.length === 0) return result;

    const rows = await (tx ?? this.prisma).$queryRaw<
      { originId: string; id: string; status: string; authorId: string }[]
    >(Prisma.sql`
      WITH RECURSIVE chain(origin_id, id, parent_id, status, author_id, depth, visited) AS (
        SELECT p.id, p.id, p.parent_id, p.status, p.author_id, 0, ARRAY[p.id]
        FROM kb_pages p
        WHERE p.id = ANY(${uniqueIds}::uuid[])
        UNION ALL
        SELECT c.origin_id, a.id, a.parent_id, a.status, a.author_id, c.depth + 1, c.visited || a.id
        FROM kb_pages a
        JOIN chain c ON a.id = c.parent_id
        WHERE c.depth < 32 AND NOT (a.id = ANY(c.visited))
      )
      SELECT origin_id AS "originId", id, status, author_id AS "authorId"
      FROM chain
      WHERE depth > 0
      ORDER BY depth ASC
    `);

    for (const row of rows) {
      let list = result.get(row.originId);
      if (!list) {
        list = [];
        result.set(row.originId, list);
      }
      list.push({ id: row.id, status: row.status, authorId: row.authorId });
    }
    return result;
  }
}
