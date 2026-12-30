import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { SYSTEM_FIELD_IDS, systemFieldValue, type ProjectNodePreview } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

/** Минимальная строка узла для DTO и расчётов дерева. */
export const nodeSelect = {
  id: true,
  projectId: true,
  parentId: true,
  kindId: true,
  treeNodeId: true,
  name: true,
  description: true,
  customFields: true,
  indicatorValues: true,
  order: true,
  createdAt: true,
} as const;

export type ProjectNodeRow = Prisma.ProjectNodeGetPayload<{ select: typeof nodeSelect }>;

export interface NewProjectNode {
  projectId: string;
  parentId: string | null;
  kindId: string;
  treeNodeId?: string | null;
  name: string;
  /** Системное описание папки (#2068). */
  description?: string;
  order: string;
  customFields: Prisma.InputJsonValue;
}

export interface ProjectNodePatch {
  name?: string;
  /** Системное описание папки (#2068). */
  description?: string;
  kindId?: string;
  treeNodeId?: string | null;
  customFields?: Prisma.InputJsonValue;
  indicatorValues?: Prisma.InputJsonValue;
  parentId?: string | null;
  order?: string;
}

/**
 * Таблица `project_nodes` — узлы дерева проекта (#467): единственная точка
 * доступа модуля. Все мутации — под advisory-локом структуры проекта
 * (`lockStructure`), сериализующим проверки лимитов/циклов с записью.
 */
@Injectable()
export class ProjectNodesRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Все узлы проекта по ключу порядка (≤ NODE_LIMITS.nodesPerProject);
   *  `take` — потолок выборки условий (#635: вызывающий берёт потолок + 1,
   *  чтобы отличить «ровно потолок» от «больше потолка»). */
  listByProject(
    projectId: string,
    tx?: TransactionClient,
    take?: number,
  ): Promise<ProjectNodeRow[]> {
    return (tx ?? this.prisma).projectNode.findMany({
      select: nodeSelect,
      where: { projectId },
      orderBy: [{ order: 'asc' }, { id: 'asc' }],
      ...(take !== undefined ? { take } : {}),
    });
  }

  /** Узел по id (без проекта): источники формул (#632) читают папку по id. */
  async findById(id: string, tx?: TransactionClient): Promise<ProjectNodeRow | null> {
    const row = await (tx ?? this.prisma).projectNode.findUnique({
      select: nodeSelect,
      where: { id },
    });
    return row;
  }

  /** Компактное превью папки по id для `GET /projects/nodes/:nodeId` и `NODE_REF_READER` (#1395). */
  async findPreviewById(id: string, tx?: TransactionClient): Promise<ProjectNodePreview | null> {
    const row = await (tx ?? this.prisma).projectNode.findUnique({
      where: { id },
      select: {
        id: true,
        projectId: true,
        name: true,
        description: true,
        code: true,
        customFields: true,
        project: { select: { name: true } },
        kind: { select: { name: true, icon: true, color: true } },
        parent: { select: { name: true } },
      },
    });
    if (!row) return null;
    const cf =
      row.customFields && typeof row.customFields === 'object' && !Array.isArray(row.customFields)
        ? (row.customFields as Record<string, unknown>)
        : null;
    const attrCode = systemFieldValue(cf, SYSTEM_FIELD_IDS.nodeCode);
    const effectiveCode =
      typeof attrCode === 'string' && attrCode.trim() !== '' ? attrCode.trim() : (row.code ?? null);
    return {
      id: row.id,
      projectId: row.projectId,
      projectName: row.project.name,
      name: row.name,
      description: row.description ?? '',
      code: effectiveCode,
      kindName: row.kind?.name ?? null,
      kindIcon: (row.kind?.icon ?? null) as ProjectNodePreview['kindIcon'],
      kindColor: (row.kind?.color ?? null) as ProjectNodePreview['kindColor'],
      parentName: row.parent?.name ?? null,
    };
  }

  /** Узлы пачкой по id (пересчёт формул удалённого атрибута, #632). */
  async listByIds(ids: readonly string[], tx?: TransactionClient): Promise<ProjectNodeRow[]> {
    if (ids.length === 0) return [];
    return (tx ?? this.prisma).projectNode.findMany({
      select: nodeSelect,
      where: { id: { in: [...new Set(ids)] } },
    });
  }

  /** Папки проектов пачкой (#630): цепочки места и имена значений условий. */
  async listByProjects(
    projectIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<ProjectNodeRow[]> {
    if (projectIds.length === 0) return [];
    return (tx ?? this.prisma).projectNode.findMany({
      select: nodeSelect,
      where: { projectId: { in: [...new Set(projectIds)] } },
      orderBy: [{ order: 'asc' }, { id: 'asc' }],
    });
  }

  /** Папки отмеченных видов (#630): охват и выдача существующим. */
  async listByKinds(kindIds: readonly string[], tx?: TransactionClient): Promise<ProjectNodeRow[]> {
    if (kindIds.length === 0) return [];
    return (tx ?? this.prisma).projectNode.findMany({
      select: nodeSelect,
      where: { kindId: { in: [...new Set(kindIds)] } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Узлы вида (событие каталога видов, #632): смена формы вида меняет
   *  доступность атрибутов у всех его папок — пересчёт по проектам. */
  async listByKind(
    kindId: string,
    tx?: TransactionClient,
  ): Promise<{ id: string; projectId: string }[]> {
    return (tx ?? this.prisma).projectNode.findMany({
      select: { id: true, projectId: true },
      where: { kindId },
    });
  }

  /** Страница узлов вида по keyset-курсору `id` (массовый пересчёт показателей, #865). */
  async listByKindPage(
    kindId: string,
    afterId: string | null,
    limit: number,
  ): Promise<{ id: string; projectId: string }[]> {
    return this.prisma.projectNode.findMany({
      select: { id: true, projectId: true },
      where: {
        kindId,
        ...(afterId ? { id: { gt: afterId } } : {}),
      },
      orderBy: { id: 'asc' },
      take: limit,
    });
  }

  /** Узел проекта (без оракула чужих: не тот проект — null). Чтение под
   *  локом структуры идёт через `tx` (F2: иначе правка пишет поверх чужого
   *  изменения значений). */
  async findInProject(
    projectId: string,
    nodeId: string,
    tx?: TransactionClient,
  ): Promise<ProjectNodeRow | null> {
    const row = await (tx ?? this.prisma).projectNode.findFirst({
      select: nodeSelect,
      where: { id: nodeId, projectId },
    });
    return row;
  }

  countByProject(projectId: string, tx?: TransactionClient): Promise<number> {
    return (tx ?? this.prisma).projectNode.count({ where: { projectId } });
  }

  /** Шифр занят другим узлом проекта (зеркало частичного unique). */

  create(tx: TransactionClient, data: NewProjectNode): Promise<ProjectNodeRow> {
    return tx.projectNode.create({ select: nodeSelect, data: { id: randomUUID(), ...data } });
  }

  async update(tx: TransactionClient, id: string, patch: ProjectNodePatch): Promise<void> {
    await tx.projectNode.update({ where: { id }, data: patch });
  }

  async remove(tx: TransactionClient, id: string): Promise<void> {
    await tx.projectNode.delete({ where: { id } });
  }

  /** Очередь структуры проекта: advisory-лок до конца транзакции — проверки
   *  лимитов/циклов и запись не перекрещиваются между собой и batch. Свежая
   *  строка проекта (статус/секретность/тип) возвращается гардам: решение
   *  «можно ли» принимается по состоянию под замком, а не по снимку до
   *  транзакции (#875, как #705). */
  async lockStructure(
    tx: TransactionClient,
    projectId: string,
  ): Promise<{
    status: string;
    visibility: string;
    typeId: string;
    folderTreeJson: unknown;
  } | null> {
    // Строка проекта — ПЕРВОЙ: единый порядок «проект → структура → узел»
    // сериализует архивацию/секретность с любой мутацией структуры и не даёт
    // ABBA: обработчики формул в той же tx идут структура → строка проекта (#705).
    const rows = await tx.$queryRaw<
      { status: string; visibility: string; typeId: string; folderTreeJson: unknown }[]
    >(
      Prisma.sql`SELECT "status", "visibility", "type_id" AS "typeId", "folder_tree_json" AS "folderTreeJson" FROM "projects" WHERE "id" = ${projectId}::uuid FOR UPDATE`,
    );
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext('nodus:project_nodes:' || ${projectId}::text))`,
    );
    return rows[0] ?? null;
  }

  /** Строковый лок узла до конца транзакции (#646): уборка значений
   *  удалённого атрибута идёт bulk-UPDATE под другим ключом
   *  (`nodus:node_kinds`), поэтому advisory-лока структуры мало — без
   *  `FOR UPDATE` PATCH успевал записать прочитанный JSONB поверх уборки и
   *  воскрешал ключ удалённого атрибута. */
  async lockNode(tx: TransactionClient, projectId: string, nodeId: string): Promise<void> {
    await tx.$executeRaw(Prisma.sql`
      SELECT 1 FROM "project_nodes"
      WHERE "id" = ${nodeId}::uuid AND "project_id" = ${projectId}::uuid
      FOR UPDATE
    `);
  }

  /** Уборка значений удалённого атрибута (#556, Р11): `custom_fields - key`
   *  только по строкам, где ключ ещё есть — повторная доставка события
   *  безвредна (идемпотентность). */
  async removeCustomFieldValues(tx: TransactionClient, fieldId: string): Promise<number> {
    return tx.$executeRaw(Prisma.sql`
      UPDATE project_nodes
      SET custom_fields = custom_fields - ${fieldId}::text
      WHERE custom_fields ? ${fieldId}::text
    `);
  }
}
