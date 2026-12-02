import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../core/database/prisma.service.js';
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
  async findPageBindingsByFileId(fileId: string): Promise<KbFilePageBinding[]> {
    const rows = await this.prisma.kbPageFile.findMany({
      where: { fileId },
      select: {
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
    return rows.map((row) => ({
      pageId: row.page.id,
      status: row.page.status,
      authorId: row.page.authorId,
      space: row.page.space,
    }));
  }
}
