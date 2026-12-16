import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import {
  parsePinnedCardTabs,
  projectFolderTreeOf,
  projectSchemeOf,
  projectTypeFormOf,
  projectTypeRolesOf,
  type PinnedCardTab,
  type ProjectFolderTree,
  type ProjectSchemeDocument,
  type ProjectType,
  type ProjectTypeForm,
  type ProjectTypeRole,
  type ProjectTypeRoles,
  type ProjectTypeUpdateBody,
} from '@nodus/contracts';

import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

const typeSelect = {
  id: true,
  name: true,
  icon: true,
  color: true,
  workflowId: true,
  form: true,
  kindIds: true,
  folderTreeJson: true,
  rolesJson: true,
  schemeJson: true,
  defaultTabsJson: true,
  archivedAt: true,
} as const;
type Row = Prisma.ProjectTypeGetPayload<{ select: typeof typeSelect }>;

/** Справочник типов проектов «Автоматизации» (#52; форма типа — Р10 #631; вкладки — #637). */
@Injectable()
export class ProjectTypesRepository {
  constructor(private readonly prisma: PrismaService) {}

  private toDto(row: Row): ProjectType {
    return {
      id: row.id,
      name: row.name,
      icon: row.icon as ProjectType['icon'],
      color: row.color as ProjectType['color'],
      workflowId: row.workflowId,
      // Слоты атрибутов формы типа проекта (вкл. системный «Шифр»); чтение толерантное (#646).
      form: projectTypeFormOf(row),
      kindIds: Array.isArray(row.kindIds) ? (row.kindIds as string[]) : null,
      folderTree: projectFolderTreeOf(row.folderTreeJson),
      roles: projectTypeRolesOf(row.rolesJson),
      scheme: projectSchemeOf(row.schemeJson),
      defaultTabs: parsePinnedCardTabs(row.defaultTabsJson),
      archivedAt: row.archivedAt?.toISOString() ?? null,
    };
  }

  async list(includeArchived: boolean): Promise<ProjectType[]> {
    const rows = await this.prisma.projectType.findMany({
      select: typeSelect,
      where: includeArchived ? {} : { archivedAt: null },
      orderBy: [{ name: 'asc' }],
    });
    return rows.map((row) => this.toDto(row));
  }

  /** Считает живые (неархивные) проекты по типам строго в пределах видимости актёра (I8, #1616). */
  async countVisibleByType(actor: {
    id: string;
    permissions: readonly string[];
  }): Promise<Map<string, number>> {
    const canViewSecret = actor.permissions.includes('project.view_secret');
    const grouped = await this.prisma.project.groupBy({
      by: ['typeId'],
      _count: { _all: true },
      where: {
        archivedAt: null,
        ...(canViewSecret
          ? {}
          : {
              OR: [{ visibility: 'open' }, { participants: { some: { userId: actor.id } } }],
            }),
      },
    });
    return new Map(grouped.map((row) => [row.typeId, row._count._all]));
  }

  /** Живые типы проектов — только id (модель связей #857: старт свежего
   *  типа задачи «нигде не подключён»). */
  async liveProjectTypeIds(tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).projectType.findMany({
      select: { id: true },
      where: { archivedAt: null },
      orderBy: [{ name: 'asc' }],
    });
    return rows.map((row) => row.id);
  }

  async findActive(id: string): Promise<ProjectType | null> {
    const row = await this.prisma.projectType.findFirst({
      select: typeSelect,
      where: { id, archivedAt: null },
    });
    return row ? this.toDto(row) : null;
  }

  /** Тип без фильтра архива: правка полей проекта живёт и у архивного типа. */
  async findById(id: string, tx?: TransactionClient): Promise<ProjectType | null> {
    const row = await (tx ?? this.prisma).projectType.findUnique({
      select: typeSelect,
      where: { id },
    });
    return row ? this.toDto(row) : null;
  }

  async nameTaken(name: string, excludeId?: string, tx?: TransactionClient): Promise<boolean> {
    const row = await (tx ?? this.prisma).projectType.findFirst({
      select: { id: true },
      where: { name, ...(excludeId ? { id: { not: excludeId } } : {}) },
    });
    return row !== null;
  }

  async create(
    tx: TransactionClient,
    data: {
      name: string;
      icon?: string;
      color?: string;
      /** Маршрут типа проекта (`Workflow.id`, kind = 'project', #856). */
      workflowId: string;
      form?: ProjectTypeForm;
      /** Допустимые виды папок (#857 — копия основы; null — все виды).
       *  Валидность id видов — контроллер каталога (копия не перепроверяет:
       *  работает как оригинал). */
      kindIds?: string[] | null;
      /** Закреплённые вкладки карточки проектов этого типа (#637). */
      defaultTabs?: PinnedCardTab[];
      /** Дерево папок типа проекта (#468). */
      folderTree?: ProjectFolderTree | null;
      /** Именованные роли типа проекта (#38). */
      roles?: ProjectTypeRole[];
      /** Схема работ типа проекта (#38). */
      scheme?: ProjectSchemeDocument;
    },
  ): Promise<ProjectType> {
    // Форма — JSONB; AST формул (#632) несёт optional-поля, которые Prisma
    // JSON-тип не выражает: на границе БД это обычный JSON (undefined не
    // сериализуется), поэтому явный каст к InputJsonValue.
    const { form, kindIds, defaultTabs, folderTree, roles, scheme, ...rest } = data;
    const row = await tx.projectType.create({
      select: typeSelect,
      data: {
        id: randomUUID(),
        ...rest,
        ...(form ? { form: form as unknown as Prisma.InputJsonValue } : {}),
        ...(kindIds !== undefined
          ? {
              kindIds: kindIds === null ? Prisma.JsonNull : (kindIds as Prisma.InputJsonValue),
            }
          : {}),
        ...(folderTree !== undefined
          ? {
              folderTreeJson:
                folderTree === null
                  ? Prisma.JsonNull
                  : (folderTree as unknown as Prisma.InputJsonValue),
            }
          : {}),
        ...(roles !== undefined ? { rolesJson: roles as unknown as Prisma.InputJsonValue } : {}),
        ...(scheme !== undefined ? { schemeJson: scheme as unknown as Prisma.InputJsonValue } : {}),
        ...(defaultTabs !== undefined
          ? { defaultTabsJson: defaultTabs as unknown as Prisma.InputJsonValue }
          : {}),
      },
    });
    return this.toDto(row);
  }

  /** Правка типа: имя, значок, цвет, форма (слоты атрибутов, Р10),
   *  допустимые виды папок (#556) и закреплённые вкладки карточки (#637). */
  async update(
    tx: TransactionClient,
    id: string,
    patch: Partial<ProjectTypeUpdateBody> & { roles?: ProjectTypeRoles },
  ): Promise<ProjectType | null> {
    const data: Prisma.ProjectTypeUpdateInput = {};
    if (patch.name !== undefined) data.name = patch.name;
    if (patch.icon !== undefined) data.icon = patch.icon;
    if (patch.color !== undefined) data.color = patch.color;
    if (patch.form !== undefined) data.form = patch.form as unknown as Prisma.InputJsonValue;
    if (patch.kindIds !== undefined) {
      data.kindIds =
        patch.kindIds === null ? Prisma.JsonNull : (patch.kindIds as Prisma.InputJsonValue);
    }
    if (patch.folderTree !== undefined) {
      data.folderTreeJson =
        patch.folderTree === null
          ? Prisma.JsonNull
          : (patch.folderTree as unknown as Prisma.InputJsonValue);
    }
    if (patch.roles !== undefined) {
      data.rolesJson = patch.roles as unknown as Prisma.InputJsonValue;
    }
    if (patch.scheme !== undefined) {
      data.schemeJson = patch.scheme as unknown as Prisma.InputJsonValue;
    }
    if (patch.defaultTabs !== undefined) {
      data.defaultTabsJson = patch.defaultTabs as unknown as Prisma.InputJsonValue;
    }
    // Фиксируем ручную правку типа, чтобы идемпотентный посев не перезаписывал настройки (#856).
    data.customizedAt = new Date();
    const result = await tx.projectType.updateMany({ where: { id }, data });
    if (result.count === 0) return null;
    const row = await tx.projectType.findUnique({ select: typeSelect, where: { id } });
    return row ? this.toDto(row) : null;
  }

  /** Обновляет только визуальную раскладку схемы типа проекта без публикации и смены `customizedAt` (#1376). */
  async updateSchemeLayout(
    tx: TransactionClient,
    id: string,
    scheme: ProjectTypeUpdateBody['scheme'],
  ): Promise<boolean> {
    const result = await tx.projectType.updateMany({
      where: { id },
      data: { schemeJson: scheme as unknown as Prisma.InputJsonValue },
    });
    return result.count > 0;
  }

  /** Advisory-лок справочника типов на транзакцию (#631 Р10): форма типа
   *  и привязки атрибутов сериализуются между собой и с уборкой значений. */
  async lockForms(tx: TransactionClient): Promise<void> {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext('nodus:project_types'))`);
  }

  /** Убрать атрибут из формы одного типа (unbind, Р3): идемпотентно.
   *  Слот формы места и есть привязка — снятие привязки чистит слот. */
  async removeFieldFromForm(
    tx: TransactionClient,
    typeId: string,
    fieldId: string,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE "project_types"
      SET "form" = jsonb_set(COALESCE("form", '{}'::jsonb), '{fields}', (
        SELECT COALESCE(jsonb_agg(e ORDER BY ord), '[]'::jsonb)
        FROM jsonb_array_elements(COALESCE("form"->'fields', '[]'::jsonb))
             WITH ORDINALITY AS t(e, ord)
        WHERE e->>'fieldId' <> ${fieldId}::text
      )),
      "updated_at" = CURRENT_TIMESTAMP
      WHERE "id" = ${typeId}::uuid
        AND COALESCE("form"->'fields', '[]'::jsonb)
            @> jsonb_build_array(jsonb_build_object('fieldId', ${fieldId}::text))
      RETURNING "id"
    `);
    return rows.length > 0;
  }

  /** Убрать атрибут из форм всех типов (удаление определения, #631):
   *  идемпотентно, возвращает изменённые типы (id + имя) — обработчик
   *  эмитит `project.type_changed` на каждый (#646). */
  async removeFieldFromForms(
    tx: TransactionClient,
    fieldId: string,
  ): Promise<{ id: string; name: string }[]> {
    return tx.$queryRaw<{ id: string; name: string }[]>(Prisma.sql`
      UPDATE "project_types"
      SET "form" = jsonb_set(COALESCE("form", '{}'::jsonb), '{fields}', (
        SELECT COALESCE(jsonb_agg(e ORDER BY ord), '[]'::jsonb)
        FROM jsonb_array_elements(COALESCE("form"->'fields', '[]'::jsonb))
             WITH ORDINALITY AS t(e, ord)
        WHERE e->>'fieldId' <> ${fieldId}::text
      )),
      "updated_at" = CURRENT_TIMESTAMP
      WHERE COALESCE("form"->'fields', '[]'::jsonb)
            @> jsonb_build_array(jsonb_build_object('fieldId', ${fieldId}::text))
      RETURNING "id", "name"
    `);
  }

  async setArchived(
    tx: TransactionClient,
    id: string,
    archived: boolean,
  ): Promise<ProjectType | null> {
    const result = await tx.projectType.updateMany({
      where: { id },
      data: { archivedAt: archived ? new Date() : null },
    });
    if (result.count === 0) return null;
    const row = await tx.projectType.findUnique({ select: typeSelect, where: { id } });
    return row ? this.toDto(row) : null;
  }

  /** Живых проектов типа (архив типа разрешён — проекты сохраняют ссылку;
   *  счётчик для вкладки «Типы проектов»). */
  async activeProjectCount(id: string): Promise<number> {
    return this.prisma.project.count({ where: { typeId: id, status: { not: 'archived' } } });
  }

  /** Состояние «засева один раз» системного типа проекта по `code` с блокировкой `FOR UPDATE` (ADR-0021, #638). */
  async findCatalogSeedStateByCode(tx: TransactionClient, code: string) {
    await tx.$queryRaw`SELECT "id" FROM "project_types" WHERE "code" = ${code} FOR UPDATE`;
    return tx.projectType.findUnique({
      where: { code },
      select: { id: true, customizedAt: true, catalogRevision: true },
    });
  }

  /** Применение системной ревизии каталога к типу проекта только при `customizedAt: null` (без TOCTOU). */
  async applyCatalogRevision(
    tx: TransactionClient,
    id: string,
    patch: {
      catalogRevision: number;
      form?: ProjectTypeForm;
      kindIds?: string[] | null;
      folderTree?: ProjectFolderTree | null;
      roles?: ProjectTypeRoles;
      scheme?: ProjectSchemeDocument;
      defaultTabs?: PinnedCardTab[];
    },
  ): Promise<boolean> {
    const data: Prisma.ProjectTypeUpdateManyMutationInput = {
      catalogRevision: patch.catalogRevision,
    };
    if (patch.form !== undefined) data.form = patch.form as unknown as Prisma.InputJsonValue;
    if (patch.kindIds !== undefined) {
      data.kindIds =
        patch.kindIds === null ? Prisma.JsonNull : (patch.kindIds as Prisma.InputJsonValue);
    }
    if (patch.folderTree !== undefined) {
      data.folderTreeJson =
        patch.folderTree === null
          ? Prisma.JsonNull
          : (patch.folderTree as unknown as Prisma.InputJsonValue);
    }
    if (patch.roles !== undefined) data.rolesJson = patch.roles as unknown as Prisma.InputJsonValue;
    if (patch.scheme !== undefined) {
      data.schemeJson = patch.scheme as unknown as Prisma.InputJsonValue;
    }
    if (patch.defaultTabs !== undefined) {
      data.defaultTabsJson = patch.defaultTabs as unknown as Prisma.InputJsonValue;
    }
    const res = await tx.projectType.updateMany({ where: { id, customizedAt: null }, data });
    return res.count > 0;
  }

  /** Батч-чтение неархивных проектов с их деревьями и схемами (для `/usage` без N+1, #38 п.20). */
  async listActiveProjectSchemes(typeIds?: readonly string[], tx?: TransactionClient) {
    return (tx ?? this.prisma).project.findMany({
      where: { archivedAt: null, ...(typeIds?.length ? { typeId: { in: [...typeIds] } } : {}) },
      select: { id: true, name: true, visibility: true, folderTreeJson: true, schemeJson: true },
    });
  }
}
