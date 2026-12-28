import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { unlink } from 'node:fs/promises';

import { Inject, Injectable, Optional } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import {
  ErrorCode,
  LIST_VIEW_LIMITS,
  type AuthUser,
  type CreateListExportBody,
  type CreateListExportResult,
  type FilterGroup,
  type ListEntity,
  type ListExportStatus,
} from '@nodus/contracts';

import { assertExportColumns, dedupeExportColumns } from './list-export-columns.js';
import {
  assertExportScope,
  buildQueuedExportQuery,
  exportFileName,
  isExportEntityEnabled,
  resolveExportActorTokens,
  writeExportCsvTempFile,
} from './list-export.helper.js';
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

/**
 * Выгрузка списка CSV (#435): «то же, что на экране» — та же видимость, рамка
 * scope, фильтр и сортировка через источник сущности. До csvSyncRows строк —
 * файл собирается в запросе (done + подписанная ссылка); больше — фоновая
 * очередь views-export. Мутация идемпотентна (Idempotency-Key).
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
    assertExportScope(body);
    await this.assertEntityEnabled(body.entity);
    const source = this.sourceOf(body.entity);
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

    const resolvedActors = await resolveExportActorTokens(user, filterTrees, this.actorResolver);

    const query: ListExportQuery = {
      entity: body.entity,
      scope: body.scope,
      filter: body.filter,
      ...(filterTrees.length > 0 ? { filterTrees } : {}),
      ...(resolvedActors ? { resolvedActors } : {}),
      ...(body.search ? { search: body.search } : {}),
      sort: body.sort,
      ...(body.letterJournal ? { letterJournal: body.letterJournal } : {}),
    };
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
    const storedScope: Record<string, unknown> = {
      ...body.scope,
      ...(body.letterJournal ? { __letterJournal: body.letterJournal } : {}),
      ...(body.search ? { __search: body.search } : {}),
    };
    const baseRecord = {
      entity: body.entity,
      scope: storedScope,
      filter: body.filter as unknown[],
      filterTrees: filterTrees.length > 0 ? filterTrees : null,
      sort: body.sort as unknown[],
      columns: body.columns as unknown[],
      actor: [...user.permissions],
      requestedBy: user.id,
    };
    if (count <= LIST_VIEW_LIMITS.csvSyncRows) {
      const { fileId, rowCount } = await this.buildAndSaveCsv(
        user,
        query,
        body.columns,
        source,
        body.entity,
      );
      if (typeof this.repo.createSyncDone === 'function') {
        await this.repo
          .createSyncDone({ id: randomUUID(), ...baseRecord, fileId, rowCount })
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
    await this.repo.create({ id: exportId, ...baseRecord });
    try {
      await this.queue.enqueue(exportId);
    } catch {
      await this.markFailed(exportId);
      throw new DomainException(
        ErrorCode.INTERNAL_ERROR,
        'Export queue is temporarily unavailable',
        undefined,
        503,
      );
    }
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
        return { status: 'failed', error: 'export failed' };
      case 'running':
        return { status: 'running' };
      default:
        return { status: 'queued' };
    }
  }

  /** Исполнение фоновой задачи (воркер): перепроверяет фичефлаг, активность и права автора. */
  async run(exportId: string): Promise<void> {
    const row = await this.repo.findById(exportId);
    if (!row || row.status === 'done') return;
    await this.repo.markRunning(exportId);
    const entity = row.entity as CreateListExportBody['entity'];
    if (!(await isExportEntityEnabled(this.featureFlags, entity))) {
      await this.markFailed(exportId);
      return;
    }
    if (this.profiles) {
      const active = await this.profiles.filterActiveUserIds([row.requestedBy]);
      if (!active.includes(row.requestedBy)) {
        await this.markFailed(exportId);
        return;
      }
    }
    // В фоновом воркере обходим 30-секундный кэш прав (`fresh: true`), чтобы отзыв роли действовал сразу.
    const permissions = this.roles
      ? await this.roles.effectivePermissions(row.requestedBy, undefined, { fresh: true })
      : ((row.actorJson ?? []) as string[]);
    const actor: AuthUser = { id: row.requestedBy, permissions } as AuthUser;
    const savedTrees = Array.isArray(row.filterTreeJson)
      ? (row.filterTreeJson as unknown as FilterGroup[])
      : [];
    const resolvedActors = await resolveExportActorTokens(actor, savedTrees, this.actorResolver);
    const query = buildQueuedExportQuery(entity, row, resolvedActors);
    try {
      const { fileId, rowCount } = await this.buildAndSaveCsv(
        actor,
        query,
        dedupeExportColumns(row.columnsJson as CreateListExportBody['columns']),
        this.sourceOf(query.entity),
        entity,
      );
      await this.repo.markDone(exportId, fileId, rowCount);
    } catch (error) {
      // Перманентные 4xx-отказы (права, валидация, превышение лимита) не ретраим.
      if (
        error instanceof DomainException &&
        typeof error.httpStatus === 'number' &&
        error.httpStatus >= 400 &&
        error.httpStatus < 500
      ) {
        await this.markFailed(exportId);
        throw new UnrecoverableError(error.message);
      }
      throw error;
    }
  }

  /** Финальный отказ (ретраи исчерпаны). */
  async markFailed(exportId: string): Promise<void> {
    await this.repo.markFailed(exportId, 'export failed').catch(() => undefined);
  }

  /** Находит провайдер данных экспорта для указанной сущности. */
  private sourceOf(entity: CreateListExportBody['entity']): ListExportSource {
    const source = this.sources.find((s) => s.supports(entity));
    if (!source) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Export of this entity is not available',
        { entity },
      );
    }
    return source;
  }

  /** Блокирует заказ выгрузки, если модуль сущности выключен фичефлагом (SEC-14, I10). */
  private async assertEntityEnabled(entity: ListEntity): Promise<void> {
    if (!(await isExportEntityEnabled(this.featureFlags, entity))) {
      throw DomainException.notFound('Feature is disabled');
    }
  }

  /** Потоково собирает CSV во временный файл на диске и передаёт поток в хранилище. */
  private async buildAndSaveCsv(
    actor: AuthUser,
    query: ListExportQuery,
    columns: CreateListExportBody['columns'],
    source: ListExportSource,
    entity: string,
  ): Promise<{ fileId: string; rowCount: number }> {
    const { filePath, size, rowCount } = await writeExportCsvTempFile(
      actor,
      query,
      columns,
      source,
      this.customFields,
    );
    const readStream = createReadStream(filePath);
    // Обработчик предотвращает неперехваченную ошибку, если storage отклонит запрос до чтения потока.
    readStream.on('error', () => undefined);
    try {
      const { fileId } = await this.storage.save(
        {
          ownerId: actor.id,
          name: exportFileName(entity),
          mime: 'text/csv',
          size,
        },
        readStream,
      );
      return { fileId, rowCount };
    } finally {
      if (!readStream.destroyed) readStream.destroy();
      if (!readStream.closed) {
        await once(readStream, 'close').catch(() => undefined);
      }
      await unlink(filePath).catch(() => undefined);
    }
  }
}
