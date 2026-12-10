import { Injectable } from '@nestjs/common';

import { Prisma } from '../../generated/prisma/client.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

/** Существующий узел системного руководства из БД для расчёта diff. */
export interface ExistingGuidePageRow {
  id: string;
  parentId: string | null;
  kind: string;
  title: string;
  contentSha: string;
  status: string;
  sortOrder: number;
  isPinned: boolean;
  version: number;
}

/** Данные для создания нового узла системного руководства. */
export interface CreateGuidePageInput {
  id: string;
  spaceId: string;
  parentId: string | null;
  kind: 'folder' | 'page';
  title: string;
  contentMarkdown: string;
  contentSha: string;
  sortOrder: number;
  isPinned: boolean;
  actorId: string;
  now: Date;
}

/** Данные для обновления существующего узла системного руководства. */
export interface UpdateGuidePageInput {
  id: string;
  parentId: string | null;
  title: string;
  contentMarkdown: string;
  contentSha: string;
  sortOrder: number;
  isPinned: boolean;
  nextVersion: number;
  recordRevision: boolean;
  actorId: string;
  now: Date;
}

/**
 * Репозиторий автосинхронизации системного «Руководства по Nodus» (#1209).
 *
 * Изолирует все Prisma-запросы синка (правило Repository pattern, `patterns.md`)
 * и держит транзакционную advisory-блокировку против гонок нескольких реплик API.
 */
@Injectable()
export class KbGuideSyncRepository {
  /** Берёт транзакционную блокировку на время синхронизации системного руководства. */
  async lockSync(tx: TransactionClient): Promise<void> {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext('kb_system_guide_sync'))`,
    );
  }

  /**
   * Находит технического автора системных статей: приоритетно `admin@nodus.by`,
   * затем любого активного администратора, затем самого раннего активного пользователя.
   */
  async findSystemAuthorId(tx: TransactionClient): Promise<string | null> {
    const defaultAdmin = await tx.user.findFirst({
      where: { email: 'admin@nodus.by', status: 'active' },
      select: { id: true },
    });
    if (defaultAdmin) return defaultAdmin.id;

    const firstActive = await tx.user.findFirst({
      where: { status: 'active' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    return firstActive?.id ?? null;
  }

  /** Создаёт или обновляет системное пространство «Руководство по Nodus» с флагом `isSystem: true`. */
  async upsertSystemSpace(
    tx: TransactionClient,
    space: {
      id: string;
      slug: string;
      name: string;
      description: string;
      icon: string;
      tone: number;
    },
    actorId: string,
  ): Promise<void> {
    await tx.kbSpace.upsert({
      where: { id: space.id },
      update: {
        name: space.name,
        slug: space.slug,
        description: space.description,
        icon: space.icon,
        tone: space.tone,
        readMode: 'all',
        editMode: 'restricted',
        isSystem: true,
        archivedAt: null,
      },
      create: {
        id: space.id,
        kind: 'corporate',
        projectId: null,
        name: space.name,
        slug: space.slug,
        description: space.description,
        icon: space.icon,
        tone: space.tone,
        readMode: 'all',
        editMode: 'restricted',
        projectEditMode: 'participants',
        curatorId: actorId,
        isSystem: true,
        createdById: actorId,
      },
    });
  }

  /** Загружает все текущие узлы системного пространства для вычисления diff. */
  async findSpacePages(tx: TransactionClient, spaceId: string): Promise<ExistingGuidePageRow[]> {
    return tx.kbPage.findMany({
      where: { spaceId },
      select: {
        id: true,
        parentId: true,
        kind: true,
        title: true,
        contentSha: true,
        status: true,
        sortOrder: true,
        isPinned: true,
        version: true,
      },
    });
  }

  /** Создаёт узел системного руководства и его первую ревизию. */
  async createPage(tx: TransactionClient, input: CreateGuidePageInput): Promise<void> {
    await tx.kbPage.create({
      data: {
        id: input.id,
        spaceId: input.spaceId,
        parentId: input.parentId,
        kind: input.kind,
        title: input.title,
        contentMarkdown: input.contentMarkdown,
        contentSha: input.contentSha,
        status: 'published',
        sortOrder: input.sortOrder,
        isPinned: input.isPinned,
        curatorId: input.actorId,
        version: 1,
        authorId: input.actorId,
        updatedById: input.actorId,
        publishedAt: input.now,
      },
    });
    await tx.kbPageRevision.create({
      data: {
        pageId: input.id,
        version: 1,
        title: input.title,
        contentMarkdown: input.contentMarkdown,
        status: 'published',
        changeNote: 'Системное руководство Nodus',
        authorId: input.actorId,
      },
    });
  }

  /** Обновляет изменившийся узел системного руководства и при правке контента пишет ревизию. */
  async updatePage(tx: TransactionClient, input: UpdateGuidePageInput): Promise<void> {
    await tx.kbPage.update({
      where: { id: input.id },
      data: {
        parentId: input.parentId,
        title: input.title,
        contentMarkdown: input.contentMarkdown,
        contentSha: input.contentSha,
        status: 'published',
        sortOrder: input.sortOrder,
        isPinned: input.isPinned,
        version: input.nextVersion,
        updatedById: input.actorId,
        publishedAt: input.now,
        archivedAt: null,
      },
    });
    if (input.recordRevision) {
      await tx.kbPageRevision.create({
        data: {
          pageId: input.id,
          version: input.nextVersion,
          title: input.title,
          contentMarkdown: input.contentMarkdown,
          status: 'published',
          changeNote: 'Автообновление системного руководства',
          authorId: input.actorId,
        },
      });
    }
  }

  /** Переводит удалённый из манифеста узел системного руководства в статус `archived`. */
  async archivePage(tx: TransactionClient, id: string, actorId: string, now: Date): Promise<void> {
    await tx.kbPage.update({
      where: { id },
      data: {
        status: 'archived',
        archivedAt: now,
        updatedById: actorId,
      },
    });
  }
}
