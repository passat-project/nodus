import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { ProjectRef } from '@nodus/contracts';
import { isFinalState } from '@nodus/contracts';
import { Prisma } from '../../generated/prisma/client.js';

import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { findProjectsPage, findProjectsPageWithPins } from './projects-page.repository.js';
import { buildProjectVisibleWhere } from './projects-where.helper.js';
import {
  projectSelect,
  type ProjectFieldsPatch,
  type ProjectListCursor,
  type ProjectListFilter,
  type ProjectListRow,
  type ProjectRefRow,
  type ProjectRow,
  type ProjectWriteData,
} from './projects.repository.types.js';

export * from './projects.repository.types.js';

/**
 * Единственная точка доступа модуля к таблице `projects` (patterns.md);
 * участники — participants.repository, типы/портфели — своими репозиториями.
 */
@Injectable()
export class ProjectsRepository {
  constructor(private readonly prisma: PrismaService) {}

  visibleWhere(filter: ProjectListFilter): Prisma.ProjectWhereInput {
    return buildProjectVisibleWhere(filter);
  }

  /** Страница журнала с серверной фильтрацией и сортировкой (#856) + 1 строка — признак следующей страницы. */
  async findPage(
    filter: ProjectListFilter,
    cursor: ProjectListCursor | null,
    limit: number,
  ): Promise<ProjectListRow[]> {
    return findProjectsPage(this.prisma, this.visibleWhere(filter), filter, cursor, limit);
  }

  /** Страница журнала вместе с картой `projectId → pinnedAt` из того же SQL-снимка (без TOCTOU-гонок). */
  async findPageWithPins(
    filter: ProjectListFilter,
    cursor: ProjectListCursor | null,
    limit: number,
  ): Promise<{ rows: ProjectListRow[]; pinnedAtMap: Map<string, string> }> {
    return findProjectsPageWithPins(this.prisma, this.visibleWhere(filter), filter, cursor, limit);
  }

  /** Счётчики журнала по папкам-портфелям (#559): видимый срез, разложенный по статусам. */
  async portfolioCounts(
    filter: ProjectListFilter,
  ): Promise<{ portfolioId: string | null; status: string; count: number }[]> {
    const rows = await this.prisma.project.groupBy({
      by: ['portfolioId', 'status'],
      where: this.visibleWhere(filter),
      _count: { _all: true },
    });
    return rows.map((row) => ({
      portfolioId: row.portfolioId,
      status: row.status,
      count: row._count._all,
    }));
  }

  findById(id: string, tx?: TransactionClient): Promise<ProjectRow | null> {
    const client = tx ?? this.prisma;
    return client.project.findUnique({ select: projectSelect, where: { id } });
  }

  /** Узкая проверка существования и видимости проекта без тяжёлых JSON-полей и JOIN. */
  findVisibilityById(
    id: string,
    tx?: TransactionClient,
  ): Promise<{ id: string; visibility: string } | null> {
    const client = tx ?? this.prisma;
    return client.project.findUnique({ select: { id: true, visibility: true }, where: { id } });
  }

  findByIdForUpdate(tx: TransactionClient, id: string): Promise<ProjectRow | null> {
    return tx.project.findUnique({ select: projectSelect, where: { id } });
  }

  /** Id проектов типа (партии пересчёта формул берут строки в одном порядке, профилактика 40P01). */
  async idsByType(typeId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).project.findMany({
      select: { id: true },
      where: { typeId },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => row.id);
  }

  /** Блокировка строки проекта в транзакции (`SELECT … FOR UPDATE`). */
  async lockForUpdate(
    tx: TransactionClient,
    id: string,
  ): Promise<{
    id: string;
    visibility: string;
    status: string;
    stageId: string;
    systemState: string;
    archivedAt: Date | null;
  } | null> {
    const rows = await tx.$queryRaw<
      {
        id: string;
        visibility: string;
        status: string;
        stage_id: string;
        system_state: string;
        archived_at: Date | null;
      }[]
    >(
      Prisma.sql`SELECT id, visibility, status, stage_id, system_state, archived_at FROM projects WHERE id = ${id}::uuid FOR UPDATE`,
    );
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      visibility: row.visibility,
      status: row.status,
      stageId: row.stage_id,
      systemState: row.system_state,
      archivedAt: row.archived_at,
    };
  }

  /** Число проектов в каждой из указанных стадий (диалог публикации маршрута, #856). */
  async countByStages(
    stageIds: readonly string[],
    tx?: TransactionClient,
    visibleForUserId?: string,
  ): Promise<Record<string, number>> {
    if (stageIds.length === 0) return {};
    const rows = await (tx ?? this.prisma).project.groupBy({
      by: ['stageId'],
      where: {
        stageId: { in: [...new Set(stageIds)] },
        ...(visibleForUserId
          ? {
              OR: [
                { visibility: 'open' },
                { participants: { some: { userId: visibleForUserId } } },
              ],
            }
          : {}),
      },
      _count: { _all: true },
    });
    const counts: Record<string, number> = {};
    for (const row of rows) counts[row.stageId] = row._count._all;
    return counts;
  }

  /** Страница id проектов указанной стадии для пачечного переноса публикации (#856). */
  async byStagePage(
    stageId: string,
    afterId: string | null,
    take: number,
  ): Promise<{ id: string }[]> {
    return this.prisma.project.findMany({
      select: { id: true },
      where: {
        stageId,
        ...(afterId ? { id: { gt: afterId } } : {}),
      },
      orderBy: { id: 'asc' },
      take,
    });
  }

  /** Синхронный пересчёт системной группы проектов стадии после публикации маршрута (#856). */
  async restateStage(stageId: string, systemState: string): Promise<number> {
    const final = isFinalState(systemState);
    const derivedStatus = final ? 'completed' : 'active';
    const updated = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE projects
      SET
        system_state = ${systemState},
        status = CASE WHEN archived_at IS NOT NULL THEN 'archived' ELSE ${derivedStatus} END,
        completed_at = CASE WHEN ${final} THEN COALESCE(completed_at, now()) ELSE NULL END,
        state_changed_at = now()
      WHERE stage_id = ${stageId}::uuid
        AND system_state <> ${systemState}
    `);
    return Number(updated);
  }

  async create(data: ProjectWriteData, tx: TransactionClient): Promise<ProjectRow> {
    return tx.project.create({
      select: projectSelect,
      data: { ...data, id: data.id ?? randomUUID() },
    });
  }

  async update(tx: TransactionClient, id: string, patch: ProjectFieldsPatch): Promise<ProjectRow> {
    return tx.project.update({ select: projectSelect, where: { id }, data: patch });
  }

  /** Активность журнала: смена состава/статуса поднимает проект вручную. */
  async touch(tx: TransactionClient, id: string): Promise<void> {
    await tx.project.updateMany({ where: { id }, data: { updatedAt: new Date() } });
  }

  /** Уборка значений удалённого атрибута области `project` (#556, F1, Р11). */
  async removeCustomFieldValues(tx: TransactionClient, fieldId: string): Promise<number> {
    return tx.$executeRaw(Prisma.sql`
      UPDATE projects
      SET custom_fields = custom_fields - ${fieldId}::text
      WHERE custom_fields ? ${fieldId}::text
    `);
  }

  /** Id проектов, где актёр участвует (любой источник). */
  async participantProjectIds(userId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).projectParticipant.findMany({
      select: { projectId: true },
      where: { userId },
      distinct: ['projectId'],
    });
    return rows.map((row) => row.projectId);
  }

  /** Все id открытых проектов (ветка видимости задач Р3). */
  async openProjectIds(tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).project.findMany({
      select: { id: true },
      where: { visibility: 'open' },
    });
    return rows.map((row) => row.id);
  }

  /** Все id секретных проектов (ветка hidden Р3). */
  async secretProjectIds(tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).project.findMany({
      select: { id: true },
      where: { visibility: 'secret' },
    });
    return rows.map((row) => row.id);
  }

  /** Сырые строки ссылок проектов по id (read-порт). */
  async refsByIds(ids: readonly string[]): Promise<ProjectRefRow[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.project.findMany({
      select: {
        id: true,
        typeId: true,
        customFields: true,
        name: true,
        color: true,
        visibility: true,
      },
      where: { id: { in: [...new Set(ids)] } },
    });
    return rows.map((row) => ({
      id: row.id,
      typeId: row.typeId,
      values: row.customFields,
      name: row.name,
      color: row.color as ProjectRef['color'],
      visibility: row.visibility as 'open' | 'secret',
    }));
  }

  /** Место счёта (#630): проекты пачкой со значениями, типом и портфелем. */
  async numberContext(ids: readonly string[], tx?: TransactionClient) {
    if (ids.length === 0) return [];
    return (tx ?? this.prisma).project.findMany({
      select: {
        id: true,
        name: true,
        typeId: true,
        portfolioId: true,
        customFields: true,
        createdAt: true,
      },
      where: { id: { in: [...new Set(ids)] } },
    });
  }

  /** Узкий батч `id → typeId` без JSONB `custom_fields` и `project_nodes` (#1616). */
  async findTypeIdsByIds(
    ids: readonly string[],
    tx?: TransactionClient,
  ): Promise<Array<{ id: string; typeId: string }>> {
    if (ids.length === 0) return [];
    return (tx ?? this.prisma).project.findMany({
      select: { id: true, typeId: true },
      where: { id: { in: [...new Set(ids)] } },
    });
  }

  /** Записи-носители номера (#630): проекты отмеченных типов. */
  async listByTypes(typeIds: readonly string[], tx?: TransactionClient) {
    if (typeIds.length === 0) return [];
    return (tx ?? this.prisma).project.findMany({
      select: {
        id: true,
        name: true,
        typeId: true,
        portfolioId: true,
        customFields: true,
        visibility: true,
        createdAt: true,
      },
      where: { typeId: { in: [...new Set(typeIds)] } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Id всех проектов указанного портфеля (#465). */
  async idsByPortfolio(portfolioId: string): Promise<string[]> {
    const rows = await this.prisma.project.findMany({
      where: { portfolioId },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** Краткое состояние проектов для БЗ и хранилища без блокировки строк (#1208, #1466). */
  async knowledgeStatesByIds(ids: readonly string[], tx?: TransactionClient) {
    if (ids.length === 0) return [];
    return (tx ?? this.prisma).project.findMany({
      select: { id: true, status: true, visibility: true, name: true },
      where: { id: { in: [...new Set(ids)] } },
    });
  }
}
