import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  normalizeNodeKindConfig,
  type NodeKind,
  type NodeKindConfig,
  type NodeKindIcon,
  type ProjectColor,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

const kindSelect = {
  id: true,
  name: true,
  icon: true,
  color: true,
  config: true,
  archivedAt: true,
} as const;
type KindRow = {
  id: string;
  name: string;
  icon: string;
  color: string;
  config: unknown;
  archivedAt: Date | null;
};

export interface NodeKindPatch {
  name?: string;
  icon?: string;
  color?: string;
  /** Конфигурация целиком: разделы заменяются вместе (Р2). */
  config?: NodeKindConfig;
  /** Системный код вида и ревизия посева (ADR-0021, #557). */
  code?: string | null;
  customizedAt?: Date | null;
  catalogRevision?: number;
}

/**
 * Таблица `node_kinds` — виды папок структуры (#467, #556): ярлык (значок +
 * цвет) и конфигурация вида (форма создания + возможности). Справочник
 * «Автоматизации»: чтение — всем, правка — project.setup.manage (гвард
 * контроллера); удаление = архивация. Уникальность имени
 * lower(btrim(name)) — выраженный индекс в миграции, проверка здесь raw-SQL
 * (Prisma выражения не декларирует, канон projects_code_key).
 *
 * Конфигурация — закрытая zod-схема контрактов: чтение толерантное
 * (`normalizeNodeKindConfig`: `{}` и битые разделы → умолчания), запись —
 * целыми разделами. Все мутации идут под advisory-локом `nodus:node_kinds`
 * (`lockForms`): чтение-изменение-запись `config` и уникальность имени
 * сериализуются (Р7).
 */
@Injectable()
export class NodeKindsRepository {
  constructor(private readonly prisma: PrismaService) {}

  toDto(row: KindRow): NodeKind {
    const config = normalizeNodeKindConfig(row.config);
    return {
      id: row.id,
      name: row.name,
      icon: row.icon as NodeKindIcon,
      color: row.color as ProjectColor,
      archivedAt: row.archivedAt?.toISOString() ?? null,
      form: config.form,
      indicators: config.indicators,
      actions: config.actions,
      titleFormula: config.titleFormula ?? null,
    };
  }

  /** Все виды: живые по имени, архивные в конце (подсказка окна создания). */
  async list(tx?: TransactionClient): Promise<NodeKind[]> {
    const rows = await (tx ?? this.prisma).nodeKind.findMany({
      select: kindSelect,
      orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { name: 'asc' }],
    });
    return rows.map((row) => this.toDto(row));
  }

  async findById(id: string, tx?: TransactionClient): Promise<NodeKind | null> {
    const row = await (tx ?? this.prisma).nodeKind.findUnique({
      select: kindSelect,
      where: { id },
    });
    return row ? this.toDto(row) : null;
  }

  /** Поиск системного/посевного вида папки по коду (`code`, ADR-0021). */
  async findByCode(code: string, tx?: TransactionClient): Promise<NodeKind | null> {
    const row = await (tx ?? this.prisma).nodeKind.findUnique({
      select: kindSelect,
      where: { code },
    });
    return row ? this.toDto(row) : null;
  }

  /** Имена видов пачкой (#632): системное поле «вид» у среза папок — один
   *  запрос вместо N (источники формул, О2). */
  async namesByIds(ids: readonly string[], tx?: TransactionClient): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await (tx ?? this.prisma).nodeKind.findMany({
      select: { id: true, name: true },
      where: { id: { in: [...new Set(ids)] } },
    });
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  async findActive(id: string): Promise<NodeKind | null> {
    const row = await this.prisma.nodeKind.findFirst({
      select: kindSelect,
      where: { id, archivedAt: null },
    });
    return row ? this.toDto(row) : null;
  }

  /** Состояние вида папки по системному коду для «засева один раз» (ADR-0021, #557). */
  async findCatalogSeedStateByCode(
    tx: TransactionClient,
    code: string,
  ): Promise<{
    id: string;
    config: unknown;
    customizedAt: Date | null;
    catalogRevision: number;
  } | null> {
    return tx.nodeKind.findUnique({
      where: { code },
      select: { id: true, config: true, customizedAt: true, catalogRevision: true },
    });
  }

  /** Живой вид с блокировкой строки до конца транзакции (`FOR SHARE`):
   *  создание папки и смена вида не разойдутся с параллельной архивацией
   *  вида — архив ждёт коммита, а не наоборот (узкая гонка Р7). */
  async findActiveForShare(tx: TransactionClient, id: string): Promise<NodeKind | null> {
    const rows = await tx.$queryRaw<KindRow[]>(Prisma.sql`
      SELECT id, name, icon, color, config, archived_at AS "archivedAt"
      FROM node_kinds
      WHERE id = ${id}::uuid AND archived_at IS NULL
      FOR SHARE
    `);
    return rows[0] ? this.toDto(rows[0]) : null;
  }

  /** Живые виды по id (валидация подсказки типа проекта). */
  async activeByIds(ids: readonly string[]): Promise<NodeKind[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.nodeKind.findMany({
      select: kindSelect,
      where: { id: { in: [...ids] }, archivedAt: null },
    });
    return rows.map((row) => this.toDto(row));
  }

  /** Имя занято без учёта регистра и краёв (зеркало уникального индекса). */
  async nameTaken(
    name: string,
    excludeId: string | null,
    tx?: TransactionClient,
  ): Promise<boolean> {
    const rows = await (tx ?? this.prisma).$queryRaw<{ id: string }[]>`
      SELECT id FROM node_kinds
      WHERE lower(btrim(name)) = lower(btrim(${name}))
        AND (${excludeId}::uuid IS NULL OR id <> ${excludeId}::uuid)
      LIMIT 1`;
    return rows.length > 0;
  }

  async create(
    tx: TransactionClient,
    data: { name: string; icon: string; color: string; config?: NodeKindConfig },
  ): Promise<NodeKind> {
    const { config, ...rest } = data;
    const row = await tx.nodeKind.create({
      select: kindSelect,
      data: {
        id: randomUUID(),
        ...rest,
        ...(config ? { config: config as Prisma.InputJsonValue } : {}),
      },
    });
    return this.toDto(row);
  }

  async update(tx: TransactionClient, id: string, patch: NodeKindPatch): Promise<NodeKind | null> {
    const data: Prisma.NodeKindUpdateInput = {};
    if (patch.name !== undefined) data.name = patch.name;
    if (patch.icon !== undefined) data.icon = patch.icon;
    if (patch.color !== undefined) data.color = patch.color;
    if (patch.config !== undefined) data.config = patch.config as Prisma.InputJsonValue;
    if (patch.code !== undefined) data.code = patch.code;
    if (patch.customizedAt !== undefined) data.customizedAt = patch.customizedAt;
    if (patch.catalogRevision !== undefined) data.catalogRevision = patch.catalogRevision;
    const updated = await tx.nodeKind.updateMany({ where: { id }, data });
    if (updated.count === 0) return null;
    const row = await tx.nodeKind.findUnique({ select: kindSelect, where: { id } });
    return row ? this.toDto(row) : null;
  }

  async setArchived(
    tx: TransactionClient,
    id: string,
    archived: boolean,
  ): Promise<NodeKind | null> {
    const updated = await tx.nodeKind.updateMany({
      where: { id },
      data: { archivedAt: archived ? new Date() : null },
    });
    if (updated.count === 0) return null;
    const row = await tx.nodeKind.findUnique({ select: kindSelect, where: { id } });
    return row ? this.toDto(row) : null;
  }

  /** Advisory-лок справочника видов на транзакцию (Р7): имя и форма
   *  сериализуются между собой и с обработчиком удаления атрибута. */
  async lockForms(tx: TransactionClient): Promise<void> {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext('nodus:node_kinds'))`);
  }

  /** Убрать атрибут из формы одного вида (unbind, Р3): идемпотентно.
   *  Слот формы места и есть привязка — снятие привязки чистит слот.
   *  NULL-безопасное сравнение и `WITH ORDINALITY` сохраняют системные/декоративные
   *  элементы без `fieldId` в исходном порядке. */
  async removeFieldFromForm(
    tx: TransactionClient,
    kindId: string,
    fieldId: string,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE node_kinds
      SET config = jsonb_set(
              config,
              '{form,fields}',
              COALESCE((
                SELECT jsonb_agg(slot ORDER BY ord)
                FROM jsonb_array_elements(COALESCE(config->'form'->'fields', '[]'::jsonb))
                     WITH ORDINALITY AS t(slot, ord)
                WHERE (slot->>'fieldId') IS DISTINCT FROM ${fieldId}::text
              ), '[]'::jsonb)
          ),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ${kindId}::uuid
        AND COALESCE(config->'form'->'fields', '[]'::jsonb)
            @> jsonb_build_array(jsonb_build_object('fieldId', ${fieldId}::text))
      RETURNING id
    `);
    return rows.length > 0;
  }

  /** Убрать атрибут из форм всех видов (удаление определения, Р11):
   *  идемпотентно, возвращает изменённые виды для события.
   *  NULL-безопасное сравнение и `WITH ORDINALITY` сохраняют элементы без `fieldId`
   *  и их исходный порядок. */
  async removeFieldFromForms(
    tx: TransactionClient,
    fieldId: string,
  ): Promise<{ id: string; name: string }[]> {
    return tx.$queryRaw<{ id: string; name: string }[]>(Prisma.sql`
      UPDATE node_kinds
      SET config = jsonb_set(
              config,
              '{form,fields}',
              COALESCE((
                SELECT jsonb_agg(slot ORDER BY ord)
                FROM jsonb_array_elements(COALESCE(config->'form'->'fields', '[]'::jsonb))
                     WITH ORDINALITY AS t(slot, ord)
                WHERE (slot->>'fieldId') IS DISTINCT FROM ${fieldId}::text
              ), '[]'::jsonb)
          ),
          updated_at = CURRENT_TIMESTAMP
      WHERE COALESCE(config->'form'->'fields', '[]'::jsonb)
            @> jsonb_build_array(jsonb_build_object('fieldId', ${fieldId}::text))
      RETURNING id, name
    `);
  }
}
