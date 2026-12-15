import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CSV_EXPORT,
  ErrorCode,
  LIST_VIEW_LIMITS,
  ancestorKindIdOfKey,
  customFieldIdOfKey,
  extractActorTokens,
  indicatorIdOfKey,
  isExportableListEntity,
  listSystemFieldLabel,
  listsStrings,
  type AuthUser,
  type CreateListExportBody,
  type CreateListExportResult,
  type ExportableListEntity,
  type FilterGroup,
  type ListEntity,
  type ListExportStatus,
  type ListSystemField,
} from '@nodus/contracts';

import { assertExportColumns, dedupeExportColumns } from './list-export-columns.js';

import { formatCsvLine } from '../../core/lists/list-csv.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import {
  DOCUMENT_URL_TTL_SECONDS,
  SignedUrlService,
} from '../../core/crypto/signed-url.service.js';
import { FeatureFlagService } from '../../core/feature-flags/feature-flag.service.js';
import { FILE_STORAGE, type FileStorage } from '../../core/ports/file-storage.port.js';
import {
  FILTER_ACTOR_RESOLVER,
  type FilterActorResolver,
} from '../../core/ports/filter-actor-resolver.port.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import { SAVED_VIEW_READER, type SavedViewReader } from './ports/saved-view-reader.port.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../custom-fields/ports/custom-field-registry.port.js';
import { ListExportsRepository } from './list-exports.repository.js';
import {
  LIST_EXPORT_SOURCE,
  type ListExportQuery,
  type ListExportSource,
} from './list-export-source.port.js';
import { ViewsExportQueue } from './views-export.queue.js';

/** Имя файла выгрузки: «Выгрузка (Задачи) 2026-11-27.csv». */
function exportFileName(entity: string): string {
  const label = listsStrings.listEntityLabels[entity as keyof typeof listsStrings.listEntityLabels];
  return `Выгрузка (${label ?? entity}) ${new Date().toISOString().slice(0, 10)}.csv`;
}

/**
 * Выгрузка списка CSV (#435): «то же, что на экране» — та же видимость, рамка
 * scope, фильтр и сортировка через источник сущности. До csvSyncRows строк —
 * файл собирается в запросе (done + подписанная ссылка); больше — фоновая
 * очередь views-export (статус по exportId; права автора снапшотятся при
 * заказе — воркер считает видимость «как на экране», а не свои). Мутация
 * идемпотентна (Idempotency-Key): реплей возвращает первый результат.
 */
@Injectable()
export class ListExportService {
  constructor(
    @Inject(LIST_EXPORT_SOURCE) private readonly sources: readonly ListExportSource[],
    private readonly repo: ListExportsRepository,
    private readonly queue: ViewsExportQueue,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    private readonly signedUrls: SignedUrlService,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Optional() private readonly featureFlags?: FeatureFlagService,
    @Optional() @Inject(USER_PROFILE_READER) private readonly profiles?: UserProfileReader,
    @Optional() @Inject(ROLE_MEMBERSHIP_READER) private readonly roles?: RoleMembershipReader,
    @Optional() @Inject(SAVED_VIEW_READER) private readonly savedViews?: SavedViewReader,
    @Optional() @Inject(FILTER_ACTOR_RESOLVER) private readonly actorResolver?: FilterActorResolver,
  ) {}

  async create(user: AuthUser, body: CreateListExportBody): Promise<CreateListExportResult> {
    if (!isExportableListEntity(body.entity)) {
      throw new DomainException(
        ErrorCode.LIST_FIELD_INVALID,
        'Export of this entity is not available',
        { entity: body.entity },
        422,
      );
    }
    await this.assertEntityEnabled(body.entity);
    const source = this.sourceOf(body.entity);
    // Папки живут только в рамке проекта — журнал/тип для них не существуют.
    if (body.entity === 'folder' && body.scope.kind !== 'project') {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Folder export requires project scope',
        { entity: body.entity, scope: body.scope.kind },
        422,
      );
    }
    // Строки реестра выгружаются только в рамке конкретного реестра (#636).
    if (body.entity === 'registry_row' && body.scope.kind !== 'registry') {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Registry export requires registry scope',
        { entity: body.entity, scope: body.scope.kind },
        422,
      );
    }
    assertExportColumns(body);

    const filterTrees: FilterGroup[] = [];
    if (body.viewId && this.savedViews) {
      const scopeCtx =
        body.scope.kind === 'project'
          ? { projectId: body.scope.projectId }
          : body.scope.kind === 'registry'
            ? { registryId: body.scope.registryId }
            : undefined;
      filterTrees.push(
        await this.savedViews.resolveFilterTree(body.viewId, body.entity, user, scopeCtx),
      );
    }
    if (body.filterTree) filterTrees.push(body.filterTree);

    const tokens = extractActorTokens(filterTrees);
    const resolvedActors =
      tokens.length > 0 && this.actorResolver
        ? await this.actorResolver.resolveTokens(user, tokens)
        : undefined;

    const query: ListExportQuery = {
      entity: body.entity,
      scope: body.scope,
      filter: body.filter,
      ...(filterTrees.length > 0 ? { filterTrees } : {}),
      ...(resolvedActors ? { resolvedActors } : {}),
      sort: body.sort,
      ...(body.letterJournal ? { letterJournal: body.letterJournal } : {}),
    };
    // Уборка просроченных выгрузок (TTL) — фоном, заказ не блокирует и не
    // падает от её ошибки (файлы старых заказов не копятся бесконечно).
    void this.repo
      .deleteExpired(LIST_VIEW_LIMITS.exportTtlDays)
      .then((fileIds) => (fileIds.length > 0 ? this.storage.remove(fileIds) : Promise.resolve()))
      .catch(() => undefined);
    const count = await source.count(user, query);
    if (count > LIST_VIEW_LIMITS.csvMaxRows) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Export selection is too large, narrow the filter',
        { rows: count, max: LIST_VIEW_LIMITS.csvMaxRows },
        422,
      );
    }
    if (count <= LIST_VIEW_LIMITS.csvSyncRows) {
      const { buffer, rowCount } = await this.build(user, query, body.columns);
      const fileId = await this.saveFile(user.id, buffer, body.entity);
      // #1238 (F3): синхронная выгрузка регистрируется в list_exports, чтобы
      // попадать под TTL-уборку и классификацию «Выгрузки» в «Хранилище».
      if (typeof this.repo.createSyncDone === 'function') {
        await this.repo
          .createSyncDone({
            id: randomUUID(),
            entity: body.entity,
            scope: body.letterJournal
              ? { ...body.scope, __letterJournal: body.letterJournal }
              : (body.scope as object),
            filter: body.filter as unknown[],
            filterTrees: filterTrees.length > 0 ? filterTrees : null,
            sort: body.sort as unknown[],
            columns: body.columns as unknown[],
            actor: [...user.permissions],
            requestedBy: user.id,
            fileId,
            rowCount,
          })
          .catch(() => undefined);
      }
      return {
        status: 'done',
        fileId,
        url: this.signedUrls.fileContentUrl(fileId, {
          version: 1,
          ttlSeconds: DOCUMENT_URL_TTL_SECONDS,
        }),
      };
    }
    const active = await this.repo.countActiveByUser(user.id);
    if (active >= LIST_VIEW_LIMITS.exportActivePerUser) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Too many active exports, wait for previous to finish',
        { active, max: LIST_VIEW_LIMITS.exportActivePerUser },
        422,
      );
    }
    const exportId = randomUUID();
    await this.repo.create({
      id: exportId,
      entity: body.entity,
      scope: body.letterJournal
        ? { ...body.scope, __letterJournal: body.letterJournal }
        : (body.scope as object),
      filter: body.filter as unknown[],
      filterTrees: filterTrees.length > 0 ? filterTrees : null,
      sort: body.sort as unknown[],
      columns: body.columns as unknown[],
      actor: [...user.permissions],
      requestedBy: user.id,
    });
    await this.queue.enqueue(exportId);
    return { status: 'queued', exportId };
  }

  /** Статус фоновой выгрузки — только её автор (чужая — 404 без оракула). */
  async statusOf(user: AuthUser, exportId: string): Promise<ListExportStatus> {
    const row = await this.repo.findById(exportId);
    if (!row || row.requestedBy !== user.id) {
      throw DomainException.notFound('List export not found');
    }
    switch (row.status) {
      case 'done':
        return {
          status: 'done',
          fileId: row.fileId!,
          url: this.signedUrls.fileContentUrl(row.fileId!, {
            version: 1,
            ttlSeconds: DOCUMENT_URL_TTL_SECONDS,
          }),
        };
      case 'failed':
        // Стабильная фраза без внутренностей исключения (сырой текст Prisma
        // утекал бы в статус); диагностика — в логе воркера.
        return { status: 'failed', error: 'export failed' };
      case 'running':
        return { status: 'running' };
      default:
        return { status: 'queued' };
    }
  }

  /** Исполнение фоновой задачи (воркер): перепроверяет фичефлаг (SEC-14),
   *  активность и свежие права автора (SEC-15), собирает CSV чанками. */
  async run(exportId: string): Promise<void> {
    const row = await this.repo.findById(exportId);
    if (!row || row.status === 'done') return;
    await this.repo.markRunning(exportId);
    const entity = row.entity as CreateListExportBody['entity'];
    if (!(await this.isEntityEnabled(entity))) {
      await this.markFailed(exportId);
      return;
    }
    // SEC-15: уволенный сотрудник не должен получать фоновую выгрузку по замороженным правам.
    if (this.profiles) {
      const active = await this.profiles.filterActiveUserIds([row.requestedBy]);
      if (!active.includes(row.requestedBy)) {
        await this.markFailed(exportId);
        return;
      }
    }
    const permissions = this.roles
      ? await this.roles.effectivePermissions(row.requestedBy)
      : ((row.actorJson ?? []) as string[]);
    const actor: AuthUser = { id: row.requestedBy, permissions } as AuthUser;
    const rawScope = (row.scopeJson ?? {}) as Record<string, unknown>;
    const { __letterJournal, ...cleanScope } = rawScope;
    const savedTrees = Array.isArray(row.filterTreeJson)
      ? (row.filterTreeJson as unknown as FilterGroup[])
      : [];
    const tokens = extractActorTokens(savedTrees);
    const resolvedActors =
      tokens.length > 0 && this.actorResolver
        ? await this.actorResolver.resolveTokens(actor, tokens)
        : undefined;
    const { buffer, rowCount } = await this.build(
      actor,
      {
        entity,
        scope: cleanScope as CreateListExportBody['scope'],
        filter: row.filterJson as CreateListExportBody['filter'],
        ...(savedTrees.length > 0 ? { filterTrees: savedTrees } : {}),
        ...(resolvedActors ? { resolvedActors } : {}),
        sort: row.sortJson as CreateListExportBody['sort'],
        ...(__letterJournal
          ? { letterJournal: __letterJournal as CreateListExportBody['letterJournal'] }
          : {}),
      },
      dedupeExportColumns(row.columnsJson as CreateListExportBody['columns']),
    );
    const fileId = await this.saveFile(row.requestedBy, buffer, entity);
    await this.repo.markDone(exportId, fileId, rowCount);
  }

  /** Финальный отказ (ретраи исчерпаны). В строку — стабильная пометка
   *  без текста исключения (утечка внутренностей в статус); полный текст
   *  ошибки воркер уже записал в лог. */
  async markFailed(exportId: string): Promise<void> {
    await this.repo.markFailed(exportId, 'export failed').catch(() => undefined);
  }

  private sourceOf(entity: CreateListExportBody['entity']): ListExportSource {
    const source = this.sources.find((s) => s.supports(entity));
    if (!source) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Export of this entity is not available',
        {
          entity,
        },
      );
    }
    return source;
  }

  /** Проверка фичефлага модуля-владельца сущности строковым литералом (SEC-14, I10). */
  private isEntityEnabled(entity: ListEntity): Promise<boolean> {
    if (!this.featureFlags) return Promise.resolve(true);
    if (!isExportableListEntity(entity)) return Promise.resolve(false);
    const exportable: ExportableListEntity = entity;
    if (exportable === 'task') return this.featureFlags.isEnabled('tasks');
    if (exportable === 'letter') return this.featureFlags.isEnabled('correspondence');
    if (exportable === 'folder') return this.featureFlags.isEnabled('projects');
    const _exhaustive: 'registry_row' = exportable;
    void _exhaustive;
    return this.featureFlags.isEnabled('registries');
  }

  /** Блокирует заказ выгрузки, если модуль сущности выключен фичефлагом (SEC-14, I10). */
  private async assertEntityEnabled(entity: ListEntity): Promise<void> {
    if (!(await this.isEntityEnabled(entity))) {
      throw DomainException.notFound('Feature is disabled');
    }
  }

  /**
   * Потоковая чанковая сборка CSV (SEC-15): вместо удержания массива 100k
   * объектов строк и двойного `lines.join` буферизует компактные UTF-8 чанки.
   */
  private async build(
    actor: AuthUser,
    query: ListExportQuery,
    rawColumns: CreateListExportBody['columns'],
  ): Promise<{ buffer: Buffer; rowCount: number }> {
    const columns = dedupeExportColumns(rawColumns);
    const source = this.sourceOf(query.entity);
    const [defs, extraLabels] = await Promise.all([
      this.customFields.definitions(),
      source.columnLabels ? source.columnLabels(actor, query) : Promise.resolve(undefined),
    ]);
    const defNames = new Map(defs.map((d) => [d.id, d.name]));
    const header = columns.map((column) => {
      const cfId = customFieldIdOfKey(column.field);
      if (cfId !== null) return defNames.get(cfId) ?? listsStrings.removedFieldLabel;
      const extra = extraLabels?.get(column.field);
      if (extra) return extra;
      if (indicatorIdOfKey(column.field) !== null || ancestorKindIdOfKey(column.field) !== null) {
        return listsStrings.removedFieldLabel;
      }
      return listSystemFieldLabel(query.entity, column.field as ListSystemField) ?? column.field;
    });
    const chunks: Buffer[] = [Buffer.from(`${CSV_EXPORT.bom}${formatCsvLine(header)}`, 'utf8')];
    let batch = '';
    let batchCount = 0;
    let rowCount = 0;
    for await (const row of source.rows(actor, query)) {
      batch += formatCsvLine(columns.map((column) => row.values[column.field] ?? null));
      batchCount += 1;
      rowCount += 1;
      if (batchCount >= 500) {
        chunks.push(Buffer.from(batch, 'utf8'));
        batch = '';
        batchCount = 0;
      }
    }
    if (batch.length > 0) chunks.push(Buffer.from(batch, 'utf8'));
    return { buffer: Buffer.concat(chunks), rowCount };
  }

  private async saveFile(ownerId: string, bytes: Buffer, entity: string): Promise<string> {
    const { fileId } = await this.storage.save(
      {
        ownerId,
        name: exportFileName(entity),
        mime: 'text/csv',
        size: bytes.length,
      },
      Readable.from([bytes]),
    );
    return fileId;
  }
}
