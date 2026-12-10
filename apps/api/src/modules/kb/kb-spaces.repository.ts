import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { KbSpaceAccessRuleInput } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { kbSpaceAccessSelect, type KbSpaceAccessRuleRow } from './kb-access.repository.js';

/** Полная запись базы знаний из БД (с правилами доступа). */
export interface KbSpaceRow {
  id: string;
  kind: string;
  projectId: string | null;
  name: string;
  slug: string;
  description: string;
  icon: string;
  tone: number;
  readMode: string;
  editMode: string;
  projectEditMode: string;
  curatorId: string | null;
  isSystem: boolean;
  createdById: string;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  accessRules: KbSpaceAccessRuleRow[];
}

/** Выборка всех колонок `kb_spaces` вместе с правилами доступа. */
const spaceSelect = {
  ...kbSpaceAccessSelect,
  slug: true,
  description: true,
  icon: true,
  tone: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** Данные для создания новой базы знаний в БД. */
export interface CreateKbSpaceRowInput {
  kind: 'corporate' | 'project';
  projectId: string | null;
  name: string;
  slug: string;
  description: string;
  icon: string;
  tone: number;
  readMode: 'all' | 'restricted';
  editMode: 'all' | 'restricted';
  projectEditMode: 'participants' | 'managers';
  curatorId: string | null;
  createdById: string;
  rules: readonly KbSpaceAccessRuleInput[];
}

/**
 * Единственная точка доступа к таблицам `kb_spaces`, `kb_space_access` и `kb_project_links` (#1208).
 */
@Injectable()
export class KbSpacesRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Возвращает список баз знаний с фильтрацией по виду и архивности. */
  async list(filter: {
    kind?: 'corporate' | 'project';
    includeArchived: boolean;
  }): Promise<KbSpaceRow[]> {
    return this.prisma.kbSpace.findMany({
      where: {
        ...(filter.kind ? { kind: filter.kind } : {}),
        ...(filter.includeArchived ? {} : { archivedAt: null }),
      },
      select: spaceSelect,
      orderBy: [{ kind: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    });
  }

  /** Находит базу знаний по ID. */
  async findById(spaceId: string, tx?: TransactionClient): Promise<KbSpaceRow | null> {
    return (tx ?? this.prisma).kbSpace.findUnique({
      where: { id: spaceId },
      select: spaceSelect,
    });
  }

  /** Находит проектную базу знаний по ID проекта (`project_id`). */
  async findByProjectId(projectId: string, tx?: TransactionClient): Promise<KbSpaceRow | null> {
    return (tx ?? this.prisma).kbSpace.findFirst({
      where: { kind: 'project', projectId },
      select: spaceSelect,
    });
  }

  /** Проверяет занятость слага в транзакции. */
  async slugExists(slug: string, tx: TransactionClient): Promise<boolean> {
    const found = await tx.kbSpace.findUnique({ where: { slug }, select: { id: true } });
    return Boolean(found);
  }

  /** Блокирует строку базы знаний (`SELECT ... FOR UPDATE`) для сериализации смены правил доступа. */
  async lockSpace(tx: TransactionClient, spaceId: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT id FROM kb_spaces WHERE id = ${spaceId}::uuid FOR UPDATE`,
    );
    return rows.length > 0;
  }

  /** Создаёт базу знаний и (если переданы) её начальные правила доступа. */
  async create(tx: TransactionClient, input: CreateKbSpaceRowInput): Promise<KbSpaceRow> {
    const id = randomUUID();
    return tx.kbSpace.create({
      data: {
        id,
        kind: input.kind,
        projectId: input.projectId,
        name: input.name,
        slug: input.slug,
        description: input.description,
        icon: input.icon,
        tone: input.tone,
        readMode: input.readMode,
        editMode: input.editMode,
        projectEditMode: input.projectEditMode,
        curatorId: input.curatorId,
        createdById: input.createdById,
        ...(input.rules.length > 0
          ? {
              accessRules: {
                create: input.rules.map((rule) => ({
                  id: randomUUID(),
                  subjectKind: rule.subjectKind,
                  subjectId: rule.subjectId,
                  level: rule.level,
                })),
              },
            }
          : {}),
      },
      select: spaceSelect,
    });
  }

  /** Обновляет реквизиты базы знаний. */
  async update(
    tx: TransactionClient,
    spaceId: string,
    patch: {
      name?: string;
      description?: string;
      icon?: string;
      tone?: number;
      projectEditMode?: string;
      curatorId?: string | null;
      archivedAt?: Date | null;
    },
  ): Promise<KbSpaceRow> {
    return tx.kbSpace.update({
      where: { id: spaceId },
      data: patch,
      select: spaceSelect,
    });
  }

  /** Атомарно заменяет режимы и список правил доступа корпоративной базы знаний. */
  async replaceAccessRules(
    tx: TransactionClient,
    spaceId: string,
    readMode: 'all' | 'restricted',
    editMode: 'all' | 'restricted',
    rules: readonly KbSpaceAccessRuleInput[],
  ): Promise<KbSpaceRow> {
    await tx.kbSpaceAccess.deleteMany({ where: { spaceId } });
    if (rules.length > 0) {
      await tx.kbSpaceAccess.createMany({
        data: rules.map((rule) => ({
          id: randomUUID(),
          spaceId,
          subjectKind: rule.subjectKind,
          subjectId: rule.subjectId,
          level: rule.level,
        })),
        skipDuplicates: true,
      });
    }
    return tx.kbSpace.update({
      where: { id: spaceId },
      data: { readMode, editMode },
      select: spaceSelect,
    });
  }

  /** Считает количество опубликованных статей (`kind = 'page', status = 'published'`) по базам. */
  async countPublishedPagesBySpaces(spaceIds: readonly string[]): Promise<Map<string, number>> {
    if (spaceIds.length === 0) return new Map();
    const rows = await this.prisma.kbPage.groupBy({
      by: ['spaceId'],
      where: {
        spaceId: { in: [...new Set(spaceIds)] },
        kind: 'page',
        status: 'published',
      },
      _count: { _all: true },
    });
    return new Map(rows.map((row) => [row.spaceId, row._count._all]));
  }

  /** Возвращает подключённые к проекту корпоративные базы знаний (ярлыки). */
  async findLinkedSpaces(projectId: string): Promise<KbSpaceRow[]> {
    const links = await this.prisma.kbProjectLink.findMany({
      where: { projectId, space: { archivedAt: null } },
      orderBy: { createdAt: 'asc' },
      select: { space: { select: spaceSelect } },
    });
    return links.map((link) => link.space);
  }

  /** Подключает корпоративную базу-ярлык к проекту (идемпотентно через upsert). */
  async upsertProjectLink(
    tx: TransactionClient,
    projectId: string,
    spaceId: string,
    createdById: string,
  ): Promise<void> {
    await tx.kbProjectLink.upsert({
      where: { projectId_spaceId: { projectId, spaceId } },
      update: {},
      create: { projectId, spaceId, createdById },
    });
  }

  /** Отключает корпоративную базу-ярлык от проекта; возвращает число удалённых строк. */
  async deleteProjectLink(
    tx: TransactionClient,
    projectId: string,
    spaceId: string,
  ): Promise<number> {
    const res = await tx.kbProjectLink.deleteMany({ where: { projectId, spaceId } });
    return res.count;
  }
}
