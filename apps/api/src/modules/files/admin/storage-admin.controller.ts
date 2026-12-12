import { Body, Controller, Get, Header, HttpCode, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  Permission,
  storageFileIdsBodySchema,
  storageFilesQuerySchema,
  storageNotifyUserBodySchema,
  storageTrashQuerySchema,
  storageUsersQuerySchema,
  type AuthUser,
  type StorageCleanupSummary,
  type StorageFileIdsBody,
  type StorageFilesQuery,
  type StorageFilesResponse,
  type StorageMutationResult,
  type StorageNotifyUserBody,
  type StorageOverviewResponse,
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
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { StorageAdminService } from './storage-admin.service.js';

/**
 * Админ-контроллер вкладки «Настройки портала → Хранилище» (`/api/v1/admin/storage/*`, #1238):
 * все 16 маршрутов закрыты правом `portal.settings.manage` (I8), без фичефлага (ядро, I10),
 * с `Cache-Control: no-store` и аудитом всех мутирующих операций.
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
  @ApiErrors(401, 403)
  overview(): Promise<StorageOverviewResponse> {
    return this.service.overview();
  }

  @Get('users')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Объём файлового хранилища по сотрудникам' })
  @ApiErrors(400, 401, 403)
  users(
    @Query(new ZodValidationPipe(storageUsersQuerySchema)) query: StorageUsersQuery,
  ): Promise<StorageUsersResponse> {
    return this.service.listUsers(query);
  }

  @Get('files')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Реестр активных файлов (только метаданные, без ссылок скачивания)' })
  @ApiErrors(400, 401, 403)
  files(
    @Query(new ZodValidationPipe(storageFilesQuerySchema)) query: StorageFilesQuery,
    @GetUser() actor: AuthUser,
  ): Promise<StorageFilesResponse> {
    return this.service.listFiles(query, actor);
  }

  @Post('files/trash')
  @HttpCode(200)
  @Audit({ action: 'storage.files.trash', entity: 'storage' })
  @ApiOperation({ summary: 'Переместить выбранные файлы в 30-дневную корзину' })
  @ApiErrors(400, 401, 403, 409)
  trashFiles(
    @Body(new ZodValidationPipe(storageFileIdsBodySchema)) body: StorageFileIdsBody,
    @GetUser() actor: AuthUser,
  ): Promise<StorageMutationResult> {
    return this.service.trashFiles(body.ids, actor);
  }

  @Get('trash')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Список файлов в 30-дневной корзине' })
  @ApiErrors(400, 401, 403)
  trash(
    @Query(new ZodValidationPipe(storageTrashQuerySchema)) query: StorageTrashQuery,
    @GetUser() actor: AuthUser,
  ): Promise<StorageTrashResponse> {
    return this.service.listTrash(query, actor);
  }

  @Post('trash/restore')
  @HttpCode(200)
  @Audit({ action: 'storage.trash.restore', entity: 'storage' })
  @ApiOperation({ summary: 'Восстановить файлы из 30-дневной корзины' })
  @ApiErrors(400, 401, 403)
  restoreTrash(
    @Body(new ZodValidationPipe(storageFileIdsBodySchema)) body: StorageFileIdsBody,
    @GetUser() actor: AuthUser,
  ): Promise<StorageMutationResult> {
    return this.service.restoreFiles(body.ids, actor);
  }

  @Post('trash/purge')
  @HttpCode(200)
  @Audit({ action: 'storage.trash.purge', entity: 'storage' })
  @ApiOperation({ summary: 'Физически удалить выбранные файлы из корзины (SILO + БД)' })
  @ApiErrors(400, 401, 403, 409)
  purgeTrash(
    @Body(new ZodValidationPipe(storageFileIdsBodySchema)) body: StorageFileIdsBody,
    @GetUser() actor: AuthUser,
  ): Promise<StorageMutationResult> {
    return this.service.purgeFiles(body.ids, actor);
  }

  @Post('trash/empty')
  @HttpCode(200)
  @Audit({ action: 'storage.trash.empty', entity: 'storage' })
  @ApiOperation({ summary: 'Очистить всю 30-дневную корзину и освободить диск' })
  @ApiErrors(401, 403)
  emptyTrash(@GetUser() actor: AuthUser): Promise<StorageMutationResult> {
    return this.service.emptyTrash(actor);
  }

  @Get('cleanup/summary')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Сводка 4 сценариев безопасной уборки' })
  @ApiErrors(401, 403)
  cleanupSummary(): Promise<StorageCleanupSummary> {
    return this.service.cleanupSummary();
  }

  @Post('cleanup/prune-versions')
  @HttpCode(200)
  @Audit({ action: 'storage.cleanup.prune_versions', entity: 'storage' })
  @ApiOperation({ summary: 'Удалить промежуточные версии ONLYOFFICE, оставив текущие' })
  @ApiErrors(401, 403)
  pruneVersions(): Promise<StorageMutationResult> {
    return this.service.pruneOldVersions();
  }

  @Post('cleanup/unclaimed-and-exports')
  @HttpCode(200)
  @Audit({ action: 'storage.cleanup.unclaimed_and_exports', entity: 'storage' })
  @ApiOperation({ summary: 'Удалить брошенные загрузки чата (>48 ч) и старые выгрузки CSV' })
  @ApiErrors(401, 403)
  cleanupUnclaimed(@GetUser() actor: AuthUser): Promise<StorageMutationResult> {
    return this.service.cleanupUnclaimedAndExports(actor);
  }

  @Post('cleanup/stale-avatars-and-previews')
  @HttpCode(200)
  @Audit({ action: 'storage.cleanup.stale_avatars_and_previews', entity: 'storage' })
  @ApiOperation({ summary: 'Удалить просроченный кэш картинок превью ссылок и старые аватары' })
  @ApiErrors(401, 403)
  cleanupStale(@GetUser() actor: AuthUser): Promise<StorageMutationResult> {
    return this.service.cleanupStaleAvatarsAndPreviews(actor);
  }

  @Post('cleanup/s3-scan')
  @HttpCode(200)
  @Audit({ action: 'storage.cleanup.s3_scan', entity: 'storage' })
  @ApiOperation({ summary: 'Шаг 1 сверки физического бакета SILO: поиск объектов-сирот' })
  @ApiErrors(401, 403, 409)
  scanS3(): Promise<StorageS3ScanResult> {
    return this.service.scanS3Orphans();
  }

  @Post('cleanup/s3-orphans')
  @HttpCode(200)
  @Audit({ action: 'storage.cleanup.s3_orphans', entity: 'storage' })
  @ApiOperation({ summary: 'Шаг 2 сверки SILO: удаление подтверждённых объектов-сирот' })
  @ApiErrors(401, 403)
  purgeS3Orphans(): Promise<StorageMutationResult> {
    return this.service.purgeS3Orphans();
  }

  @Post('reindex')
  @HttpCode(200)
  @Audit({ action: 'storage.reindex', entity: 'storage' })
  @ApiOperation({ summary: 'Ручная пересборка индекса принадлежности файлов' })
  @ApiErrors(401, 403, 409)
  reindex(): Promise<{ indexedCount: number; indexedAt: string }> {
    return this.service.reindex();
  }

  @Post('notify-user')
  @HttpCode(200)
  @Audit({ action: 'storage.notify_user', entity: 'storage' })
  @ApiOperation({ summary: 'Отправить мягкое уведомление сотруднику о крупном объёме файлов' })
  @ApiErrors(400, 401, 403, 404, 429)
  notifyUser(
    @Body(new ZodValidationPipe(storageNotifyUserBodySchema)) body: StorageNotifyUserBody,
    @GetUser() actor: AuthUser,
  ): Promise<{ sent: true }> {
    return this.service.notifyUser(body.userId, body.note, actor);
  }
}
