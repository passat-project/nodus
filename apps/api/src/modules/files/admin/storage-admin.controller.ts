import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  Permission,
  storageCleanupSummarySchema,
  storageFileIdsBodySchema,
  storageFilesQuerySchema,
  storageFilesResponseSchema,
  storageFileUsagesResponseSchema,
  storageMutationResultSchema,
  storageNotifyUserBodySchema,
  storageNotifyUserResponseSchema,
  storageOverviewResponseSchema,
  storageReindexResponseSchema,
  storageS3ScanResultSchema,
  storageTrashQuerySchema,
  storageTrashResponseSchema,
  storageUsersQuerySchema,
  storageUsersResponseSchema,
  type AuthUser,
  type StorageCleanupSummary,
  type StorageFileIdsBody,
  type StorageFilesQuery,
  type StorageFilesResponse,
  type StorageFileUsagesResponse,
  type StorageMutationResult,
  type StorageNotifyUserBody,
  type StorageNotifyUserResponse,
  type StorageOverviewResponse,
  type StorageReindexResponse,
  type StorageS3ScanResult,
  type StorageTrashQuery,
  type StorageTrashResponse,
  type StorageUsersQuery,
  type StorageUsersResponse,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { StorageAdminService } from './storage-admin.service.js';

/**
 * Админ-контроллер вкладки «Настройки портала → Хранилище» (`/api/v1/admin/storage/*`, #1238):
 * все 17 маршрутов закрыты правом `portal.settings.manage` (I8), без фичефлага (ядро, I10),
 * с полными OpenAPI-схемами (I2), `Cache-Control: no-store` на GET и аудитом всех POST-мутаций.
 */
@ApiTags('storage-admin')
@ApiBearerAuth()
@Controller('admin/storage')
@RequirePermissions(Permission.PORTAL_SETTINGS_MANAGE)
export class StorageAdminController {
  constructor(private readonly service: StorageAdminService) {}

  @Get('overview')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Сводка диска сервера, SILO, БД PostgreSQL, бэкапа и графиков' })
  @ApiOkResponse({ standardSchema: storageOverviewResponseSchema })
  @ApiErrors(401, 403)
  overview(@GetUser() actor: AuthUser): Promise<StorageOverviewResponse> {
    return this.service.overview(actor);
  }

  @Get('users')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Объём файлового хранилища по сотрудникам' })
  @ApiOkResponse({ standardSchema: storageUsersResponseSchema })
  @ApiErrors(400, 401, 403)
  users(
    @Query({
      schema: storageUsersQuerySchema,
      pipes: [new ZodValidationPipe(storageUsersQuerySchema)],
    })
    query: StorageUsersQuery,
    @GetUser() actor: AuthUser,
  ): Promise<StorageUsersResponse> {
    return this.service.listUsers(query, actor);
  }

  @Get('files')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Реестр активных физических файлов (только метаданные, без ссылок скачивания)',
  })
  @ApiOkResponse({ standardSchema: storageFilesResponseSchema })
  @ApiErrors(400, 401, 403)
  files(
    @Query({
      schema: storageFilesQuerySchema,
      pipes: [new ZodValidationPipe(storageFilesQuerySchema)],
    })
    query: StorageFilesQuery,
    @GetUser() actor: AuthUser,
  ): Promise<StorageFilesResponse> {
    return this.service.listFiles(query, actor);
  }

  @Get('files/:id/usages')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Список всех видимых мест использования физического файла' })
  @ApiOkResponse({ standardSchema: storageFileUsagesResponseSchema })
  @ApiErrors(400, 401, 403, 404)
  fileUsages(
    @Param('id', ParseUUIDPipe) id: string,
    @GetUser() actor: AuthUser,
  ): Promise<StorageFileUsagesResponse> {
    return this.service.listFileUsages(id, actor);
  }

  @Post('files/trash')
  @HttpCode(200)
  @Audit({ action: 'storage.files.trash', entity: 'storage' })
  @ApiOperation({ summary: 'Переместить выбранные файлы в 30-дневную корзину' })
  @ApiOkResponse({ standardSchema: storageMutationResultSchema })
  @ApiErrors(400, 401, 403, 409)
  @ApiIdempotencyKey()
  trashFiles(
    @Body({
      schema: storageFileIdsBodySchema,
      pipes: [new ZodValidationPipe(storageFileIdsBodySchema)],
    })
    body: StorageFileIdsBody,
    @GetUser() actor: AuthUser,
  ): Promise<StorageMutationResult> {
    return this.service.trashFiles(body.ids, actor, Boolean(body.includeAllCopies));
  }

  @Get('trash')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Список файлов в 30-дневной корзине' })
  @ApiOkResponse({ standardSchema: storageTrashResponseSchema })
  @ApiErrors(400, 401, 403)
  trash(
    @Query({
      schema: storageTrashQuerySchema,
      pipes: [new ZodValidationPipe(storageTrashQuerySchema)],
    })
    query: StorageTrashQuery,
    @GetUser() actor: AuthUser,
  ): Promise<StorageTrashResponse> {
    return this.service.listTrash(query, actor);
  }

  @Post('trash/restore')
  @HttpCode(200)
  @Audit({ action: 'storage.trash.restore', entity: 'storage' })
  @ApiOperation({ summary: 'Восстановить файлы из 30-дневной корзины' })
  @ApiOkResponse({ standardSchema: storageMutationResultSchema })
  @ApiErrors(400, 401, 403)
  @ApiIdempotencyKey()
  restoreTrash(
    @Body({
      schema: storageFileIdsBodySchema,
      pipes: [new ZodValidationPipe(storageFileIdsBodySchema)],
    })
    body: StorageFileIdsBody,
    @GetUser() actor: AuthUser,
  ): Promise<StorageMutationResult> {
    return this.service.restoreFiles(body.ids, actor, Boolean(body.includeAllCopies));
  }

  @Post('trash/purge')
  @HttpCode(200)
  @Audit({ action: 'storage.trash.purge', entity: 'storage' })
  @ApiOperation({ summary: 'Физически удалить выбранные файлы из корзины (SILO + БД)' })
  @ApiOkResponse({ standardSchema: storageMutationResultSchema })
  @ApiErrors(400, 401, 403, 409)
  @ApiIdempotencyKey()
  purgeTrash(
    @Body({
      schema: storageFileIdsBodySchema,
      pipes: [new ZodValidationPipe(storageFileIdsBodySchema)],
    })
    body: StorageFileIdsBody,
    @GetUser() actor: AuthUser,
  ): Promise<StorageMutationResult> {
    return this.service.purgeFiles(body.ids, actor, Boolean(body.includeAllCopies));
  }

  @Post('trash/empty')
  @HttpCode(200)
  @Audit({ action: 'storage.trash.empty', entity: 'storage' })
  @ApiOperation({ summary: 'Очистить всю 30-дневную корзину и освободить диск' })
  @ApiOkResponse({ standardSchema: storageMutationResultSchema })
  @ApiErrors(401, 403)
  @ApiIdempotencyKey()
  emptyTrash(@GetUser() actor: AuthUser): Promise<StorageMutationResult> {
    return this.service.emptyTrash(actor);
  }

  @Get('cleanup/summary')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Сводка 4 сценариев безопасной уборки' })
  @ApiOkResponse({ standardSchema: storageCleanupSummarySchema })
  @ApiErrors(401, 403)
  cleanupSummary(@GetUser() actor: AuthUser): Promise<StorageCleanupSummary> {
    return this.service.cleanupSummary(actor);
  }

  @Post('cleanup/prune-versions')
  @HttpCode(200)
  @Audit({ action: 'storage.cleanup.prune_versions', entity: 'storage' })
  @ApiOperation({ summary: 'Удалить промежуточные версии ONLYOFFICE, оставив текущие' })
  @ApiOkResponse({ standardSchema: storageMutationResultSchema })
  @ApiErrors(401, 403)
  @ApiIdempotencyKey()
  pruneVersions(@GetUser() actor: AuthUser): Promise<StorageMutationResult> {
    return this.service.pruneOldVersions(actor);
  }

  @Post('cleanup/unclaimed-and-exports')
  @HttpCode(200)
  @Audit({ action: 'storage.cleanup.unclaimed_and_exports', entity: 'storage' })
  @ApiOperation({ summary: 'Удалить брошенные загрузки чата (>48 ч) и старые выгрузки CSV' })
  @ApiOkResponse({ standardSchema: storageMutationResultSchema })
  @ApiErrors(401, 403)
  @ApiIdempotencyKey()
  cleanupUnclaimed(@GetUser() actor: AuthUser): Promise<StorageMutationResult> {
    return this.service.cleanupUnclaimedAndExports(actor);
  }

  @Post('cleanup/stale-avatars-and-previews')
  @HttpCode(200)
  @Audit({ action: 'storage.cleanup.stale_avatars_and_previews', entity: 'storage' })
  @ApiOperation({ summary: 'Удалить просроченный кэш картинок превью ссылок и старые аватары' })
  @ApiOkResponse({ standardSchema: storageMutationResultSchema })
  @ApiErrors(401, 403)
  @ApiIdempotencyKey()
  cleanupStale(@GetUser() actor: AuthUser): Promise<StorageMutationResult> {
    return this.service.cleanupStaleAvatarsAndPreviews(actor);
  }

  @Post('cleanup/s3-scan')
  @HttpCode(200)
  @Audit({ action: 'storage.cleanup.s3_scan', entity: 'storage' })
  @ApiOperation({ summary: 'Шаг 1 сверки физического бакета SILO: поиск объектов-сирот' })
  @ApiOkResponse({ standardSchema: storageS3ScanResultSchema })
  @ApiErrors(401, 403, 409)
  @ApiIdempotencyKey()
  scanS3(): Promise<StorageS3ScanResult> {
    return this.service.scanS3Orphans();
  }

  @Post('cleanup/s3-orphans')
  @HttpCode(200)
  @Audit({ action: 'storage.cleanup.s3_orphans', entity: 'storage' })
  @ApiOperation({ summary: 'Шаг 2 сверки SILO: удаление подтверждённых объектов-сирот' })
  @ApiOkResponse({ standardSchema: storageMutationResultSchema })
  @ApiErrors(401, 403, 409)
  @ApiIdempotencyKey()
  purgeS3Orphans(): Promise<StorageMutationResult> {
    return this.service.purgeS3Orphans();
  }

  @Post('reindex')
  @HttpCode(200)
  @Audit({ action: 'storage.reindex', entity: 'storage' })
  @ApiOperation({ summary: 'Ручная пересборка индекса принадлежности файлов' })
  @ApiOkResponse({ standardSchema: storageReindexResponseSchema })
  @ApiErrors(401, 403, 409)
  @ApiIdempotencyKey()
  reindex(): Promise<StorageReindexResponse> {
    return this.service.reindex();
  }

  @Post('notify-user')
  @HttpCode(200)
  @Audit({ action: 'storage.notify_user', entity: 'storage' })
  @ApiOperation({ summary: 'Отправить мягкое уведомление сотруднику о крупном объёме файлов' })
  @ApiOkResponse({ standardSchema: storageNotifyUserResponseSchema })
  @ApiErrors(400, 401, 403, 404, 429)
  @ApiIdempotencyKey()
  notifyUser(
    @Body({
      schema: storageNotifyUserBodySchema,
      pipes: [new ZodValidationPipe(storageNotifyUserBodySchema)],
    })
    body: StorageNotifyUserBody,
    @GetUser() actor: AuthUser,
  ): Promise<StorageNotifyUserResponse> {
    return this.service.notifyUser(body.userId, body.note, actor);
  }
}
