import { Injectable } from '@nestjs/common';
import type {
  CreateSavedViewBody,
  FilterGroup,
  ListEntity,
  ListViewLevel,
  ListViewScope,
  SavedView,
  UpdateSavedViewBody,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

/** Настройка фильтра в строке БД: рамка + уровень + ключ поверхности. */
export type SavedViewRow = Prisma.SavedViewGetPayload<Record<string, never>>;

/**
 * Хранилище сохранённых фильтров списков (#435, #1319): таблица `saved_views`.
 * Права и семантику рамки проверяет сервис — репозиторий только CRUD.
 */
@Injectable()
export class SavedViewsRepository {
  constructor(private readonly prisma: PrismaService) {}

  create(
    body: CreateSavedViewBody,
    level: ListViewLevel,
    actorId: string,
    tx?: TransactionClient,
  ): Promise<SavedViewRow> {
    const viewKey = body.scope.kind === 'journal' ? (body.scope.viewKey ?? null) : null;
    return (tx ?? this.prisma).savedView.create({
      data: {
        name: body.name,
        entity: body.entity,
        level,
        scopeKind: body.scope.kind,
        scopeJson: body.scope as object,
        configJson: configOf(body) as unknown as Prisma.InputJsonValue,
        ownerId: level === 'personal' ? actorId : null,
        projectId: body.scope.kind === 'project' ? body.scope.projectId : null,
        typeId: body.scope.kind === 'type_default' ? body.scope.typeId : null,
        registryId: body.scope.kind === 'registry' ? body.scope.registryId : null,
        viewKey,
        createdBy: actorId,
      },
    });
  }

  findById(id: string, tx?: TransactionClient): Promise<SavedViewRow | null> {
    return (tx ?? this.prisma).savedView.findUnique({ where: { id } });
  }

  /**
   * Блокирует строку `saved_views` в текущей транзакции (`FOR UPDATE` / `FOR SHARE`)
   * и перечитывает актуальный снимок (защита от TOCTOU и lost update JSONB, §6.5).
   */
  async lockById(
    id: string,
    tx: TransactionClient,
    mode: 'update' | 'share' = 'update',
  ): Promise<SavedViewRow | null> {
    if (typeof tx.$executeRaw === 'function') {
      const clause = mode === 'share' ? Prisma.raw('FOR SHARE') : Prisma.raw('FOR UPDATE');
      await tx.$executeRaw(
        Prisma.sql`SELECT "id" FROM "saved_views" WHERE "id" = ${id}::uuid ${clause}`,
      );
    }
    return this.findById(id, tx);
  }

  /** Правка фильтра поверх хранящегося конфига (плюс смена `level` в `journal` для Админа). */
  async update(
    id: string,
    current: SavedViewRow,
    patch: UpdateSavedViewBody,
    nextLevel?: { level: ListViewLevel; ownerId: string | null },
    tx?: TransactionClient,
  ): Promise<SavedViewRow> {
    const config: SavedViewConfig = { ...(current.configJson as unknown as SavedViewConfig) };
    if (patch.filter !== undefined) config.filter = patch.filter;
    if (patch.filterTree !== undefined) config.filterTree = patch.filterTree ?? null;
    if (patch.includeColumns !== undefined) config.includeColumns = patch.includeColumns;
    if (patch.taskScope !== undefined) config.taskScope = patch.taskScope ?? null;
    if (patch.sort !== undefined) config.sort = patch.sort;
    if (patch.group !== undefined) config.group = patch.group ?? null;
    if (patch.totals !== undefined) config.totals = patch.totals;
    if (patch.columns !== undefined) config.columns = patch.columns;
    const data: Prisma.SavedViewUpdateInput = {
      configJson: config as unknown as Prisma.InputJsonValue,
    };
    if (patch.name !== undefined) data.name = patch.name;
    if (nextLevel) {
      data.level = nextLevel.level;
      data.ownerId = nextLevel.ownerId;
    }
    return (tx ?? this.prisma).savedView.update({ where: { id }, data });
  }

  remove(id: string, tx?: TransactionClient): Promise<void> {
    return (tx ?? this.prisma).savedView.delete({ where: { id } }).then(() => undefined);
  }

  /** Личные фильтры пользователя (рамка журнала). */
  personalOf(ownerId: string, entity?: ListEntity): Promise<SavedViewRow[]> {
    return this.prisma.savedView.findMany({
      where: { level: 'personal', scopeKind: 'journal', ownerId, ...(entity ? { entity } : {}) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Общие корпоративные фильтры (`level = 'company'`, рамка журнала). */
  companyOf(entity?: ListEntity): Promise<SavedViewRow[]> {
    return this.prisma.savedView.findMany({
      where: { level: 'company', scopeKind: 'journal', ...(entity ? { entity } : {}) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Фильтры журнала для `workspace` по правилам видимости `viewKey` (#1319 Р2). */
  journalForWorkspace(
    ownerId: string,
    entity: ListEntity,
    viewKey: string,
  ): Promise<SavedViewRow[]> {
    const viewKeyFilter: Prisma.SavedViewWhereInput =
      entity === 'task'
        ? { OR: [{ viewKey: null }, { viewKey: 'tasks' }, { viewKey }] }
        : entity === 'letter'
          ? { OR: [{ viewKey: null }, { viewKey }] }
          : { OR: [{ viewKey }, { viewKey: null }] };

    return this.prisma.savedView.findMany({
      where: {
        entity,
        scopeKind: 'journal',
        AND: [
          viewKeyFilter,
          {
            OR: [{ level: 'company' }, { level: 'personal', ownerId }],
          },
        ],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Настройки личной рамки проекта (владелец — пользователь). */
  personalInProject(ownerId: string, projectId: string): Promise<SavedViewRow[]> {
    return this.prisma.savedView.findMany({
      where: { level: 'personal', scopeKind: 'project', ownerId, projectId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Общие проектные настройки рамки. */
  projectOf(projectId: string): Promise<SavedViewRow[]> {
    return this.prisma.savedView.findMany({
      where: { level: 'project', projectId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Личные настройки страницы реестра (#636). */
  personalInRegistry(ownerId: string, registryId: string): Promise<SavedViewRow[]> {
    return this.prisma.savedView.findMany({
      where: { level: 'personal', scopeKind: 'registry', ownerId, registryId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Списки типов по умолчанию (настройка у типа). */
  typeDefaults(typeIds: readonly string[]): Promise<SavedViewRow[]> {
    if (typeIds.length === 0) return Promise.resolve([]);
    return this.prisma.savedView.findMany({
      where: { level: 'type_default', typeId: { in: [...new Set(typeIds)] } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /** Все списки типов по умолчанию (каталог настройщика). */
  allTypeDefaults(): Promise<SavedViewRow[]> {
    return this.prisma.savedView.findMany({
      where: { level: 'type_default' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }
}

/**
 * Проверяет, совместим ли `viewKey` общего корпоративного фильтра с поверхностью `targetViewKey`
 * (единое правило видимости для `journalForWorkspace` и `FilterDefaultsService.applyForAll`, #1319).
 */
export function isCompanyViewCompatibleWithViewKey(
  entity: string,
  viewViewKey: string | null,
  targetViewKey: string,
): boolean {
  if (viewViewKey === null || viewViewKey === targetViewKey) return true;
  return entity === 'task' && viewViewKey === 'tasks';
}

/** Определяет уровень фильтра из рамки и явного `level` (#435, #1319). */
export function resolveLevel(body: CreateSavedViewBody): ListViewLevel {
  switch (body.scope.kind) {
    case 'journal':
      return body.level === 'company' ? 'company' : 'personal';
    case 'registry':
      return 'personal';
    case 'type_default':
      return 'type_default';
    case 'project':
      return body.level === 'project' ? 'project' : 'personal';
  }
}

function configOf(body: Partial<CreateSavedViewBody>): SavedViewConfig {
  return {
    filter: body.filter ?? [],
    filterTree: body.filterTree ?? null,
    includeColumns: body.includeColumns ?? false,
    ...(body.taskScope !== undefined ? { taskScope: body.taskScope } : {}),
    sort: body.sort ?? [],
    group: body.group ?? null,
    totals: body.totals ?? [],
    columns: body.columns ?? [],
  };
}

/** Форма `configJson` строки (разделы настройки фильтра). */
interface SavedViewConfig {
  filter: CreateSavedViewBody['filter'];
  filterTree?: FilterGroup | null;
  includeColumns?: boolean;
  taskScope?: CreateSavedViewBody['taskScope'] | null;
  sort: CreateSavedViewBody['sort'];
  group: CreateSavedViewBody['group'] | null;
  totals: CreateSavedViewBody['totals'];
  columns: CreateSavedViewBody['columns'];
}

/** Строка БД → DTO контракта (мигрируемые старые строки с колонками получают `includeColumns: true`). */
export function savedViewDto(row: SavedViewRow): SavedView {
  const config = row.configJson as {
    filter?: SavedView['filter'];
    filterTree?: FilterGroup | null;
    includeColumns?: boolean;
    taskScope?: SavedView['taskScope'] | null;
    sort?: SavedView['sort'];
    group?: SavedView['group'] | null;
    totals?: SavedView['totals'];
    columns?: SavedView['columns'];
  };
  const columns = config.columns ?? [];
  const includeColumns =
    config.includeColumns !== undefined ? config.includeColumns : columns.length > 0;

  return {
    id: row.id,
    name: row.name,
    entity: row.entity as SavedView['entity'],
    scope: row.scopeJson as ListViewScope,
    level: row.level as ListViewLevel,
    filter: config.filter ?? [],
    ...(config.filterTree ? { filterTree: config.filterTree } : {}),
    includeColumns,
    ...(config.taskScope ? { taskScope: config.taskScope } : {}),
    sort: config.sort ?? [],
    group: config.group ?? undefined,
    totals: config.totals ?? [],
    columns,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
  };
}
