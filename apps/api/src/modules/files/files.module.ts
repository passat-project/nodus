import { Global, Module } from '@nestjs/common';

import { AVATAR_PROCESSOR } from '../../core/ports/avatar-processor.port.js';
import { FILE_STORAGE } from '../../core/ports/file-storage.port.js';
import { FileStorageProvider } from './file-storage.provider.js';
import { FILES_CONFIG, getFilesConfig } from './files.config.js';
import { FilesDashboardProvider } from './dashboard/files-dashboard.provider.js';
import { FilesController } from './files.controller.js';
import { DiscoveryModule } from '@nestjs/core';
import { FILE_OBJECT_READER } from '../../core/ports/file-object-reader.port.js';
import { FILE_TEXT_PURGER } from '../../core/ports/file-text-purger.port.js';
import { FILE_TEXT_READER } from '../../core/ports/file-text-reader.port.js';
import { FileAccessRegistry } from '../../core/ports/file-access.registry.js';
import { StorageUsageRegistry } from '../../core/ports/storage-usage.registry.js';
import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { FilesRepository } from './files.repository.js';
import { FileObjectReaderProvider } from './ports/file-object-reader.provider.js';
import { FileTextPurgerProvider } from './ports/file-text-purger.provider.js';
import { FileTextReaderProvider } from './ports/file-text-reader.provider.js';
import { ContentBlobService } from './storage/content-blob.service.js';
import { FileBlobsRepository } from './storage/file-blobs.repository.js';
import { MinioStorageDriver } from './storage/minio-storage.driver.js';
import { OFFICE_CONFIG, getOfficeConfig } from './office/office.config.js';
import { OfficeCallbackService } from './office/office-callback.service.js';
import { OfficeCommandService } from './office/office-command.service.js';
import { OfficeController } from './office/office.controller.js';
import { OfficeSessionService } from './office/office-session.service.js';
import { OfficeSessionsStore } from './office/office-sessions.store.js';
import { OfficeTokenService } from './office/office-token.service.js';
import { DERIVATIVES_CONFIG, getDerivativesConfig } from './derivatives/derivatives.config.js';
import { GotenbergConverterProvider } from './derivatives/gotenberg-converter.provider.js';
import { DOCUMENT_CONVERTER } from '../../core/ports/document-converter.port.js';
import { DerivativesQueue } from './derivatives/derivatives.queue.js';
import { DerivativesRepository } from './derivatives/derivatives.repository.js';
import { DerivativesService } from './derivatives/derivatives.service.js';
import { DerivativesWorker } from './derivatives/derivatives.worker.js';
import { AvatarService } from './avatars/avatar.service.js';
import { StaleMultipartSweeper } from './storage/stale-multipart.sweeper.js';
import { StaleMultipartUploadsJob } from './storage/stale-multipart.job.js';
import { FilesTrashRepository } from './storage/files-trash.repository.js';
import { FilesVersionsPruneRepository } from './storage/files-versions-prune.repository.js';
import { FilesTrashPurgeSweeper } from './storage/files-trash-purge.sweeper.js';
import { FilesTrashPurgeJob } from './storage/files-trash-purge.job.js';
import { StorageAdminController } from './admin/storage-admin.controller.js';
import { StorageAdminService } from './admin/storage-admin.service.js';
import { StorageCleanupService } from './admin/storage-cleanup.service.js';
import { StorageIndexRepository } from './admin/storage-index.repository.js';
import { StorageIndexService } from './admin/storage-index.service.js';
import { StorageMaintenanceQueue } from './admin/storage-maintenance.queue.js';
import { StorageOverviewRepository } from './admin/storage-overview.repository.js';
import { StorageQueryRepository } from './admin/storage-query.repository.js';
import { StorageS3OrphansService } from './admin/storage-s3-orphans.service.js';
import { StorageSystemMetricsService } from './admin/storage-system-metrics.service.js';
import { AttachmentSentHandler } from './events/attachment-sent.handler.js';
import { LetterReceivedHandler } from './events/letter-received.handler.js';
import { StoragePrivacyIndexHandler } from './events/storage-privacy-index.handler.js';
import { TaskAttachmentDerivativesHandler } from './events/task-attachment-derivatives.handler.js';
import {
  LetterConfidentialTextHandler,
  LetterDeletedTextHandler,
} from './events/letter-text-cache.handler.js';
import { OfficeUserDeactivatedHandler } from './events/office-user-deactivated.handler.js';
import {
  FileOcrLetterHandler,
  FileOcrRequestedHandler,
  FileOcrVersionHandler,
} from './events/file-ocr.handler.js';
import { FILE_OCR_CONFIG, getFileOcrConfig } from './ocr/file-ocr.config.js';
import { FileOcrAutonomyRepository } from './ocr/file-ocr-autonomy.repository.js';
import { FileOcrAutonomySweeper } from './ocr/file-ocr-autonomy.sweeper.js';
import { FileOcrQueue } from './ocr/file-ocr.queue.js';
import { FileOcrService } from './ocr/file-ocr.service.js';
import { FileOcrWorker } from './ocr/file-ocr.worker.js';
import { FileTextController } from './text/file-text.controller.js';
import { FileTextPagesRepository } from './text/file-text-pages.repository.js';
import { FileTextQueryService } from './text/file-text-query.service.js';
import { FileTextService } from './text/file-text.service.js';
import { FileSearchSourceProvider } from './search/file-search-source.provider.js';

/**
 * Модуль files (M9, #57 ADR-0013 + #138 движок просмотра + #139 конвейер
 * производных): объектное хранилище + метаданные file_objects/file_versions
 * + ONLYOFFICE-сессии + PDF-производные (Gotenberg, очередь BullMQ).
 * Наружу (I3): порт FILE_STORAGE, GET /files/:id/content по подписи,
 * office-эндпоинты (#138). @Global — как CryptoModule: токен FILE_STORAGE
 * инжектится модулями-потребителями (chat, дальше correspondence) БЕЗ
 * межмодульного импорта (I3/I6); обратное направление (права контекста) —
 * реестр FileAccessRegistry: потребители регистрируют контрибьютора
 * статическим маркером `fileAccessContext`, DiscoveryService его находит.
 * Своего фичефлага нет: офис-движок гейтится OFFICE_ENABLED (внутри
 * колбэка/сессии), маршруты потребителя — под его флагом.
 */
@Global()
@Module({
  imports: [DiscoveryModule],
  controllers: [FilesController, FileTextController, OfficeController, StorageAdminController],
  providers: [
    { provide: FILES_CONFIG, useFactory: getFilesConfig },
    { provide: OFFICE_CONFIG, useFactory: getOfficeConfig },
    { provide: DERIVATIVES_CONFIG, useFactory: getDerivativesConfig },
    { provide: FILE_OCR_CONFIG, useFactory: () => getFileOcrConfig() },
    MinioStorageDriver,
    FileBlobsRepository,
    ContentBlobService,
    FilesRepository,
    FilesTrashRepository,
    FilesVersionsPruneRepository,
    FileAccessRegistry,
    StorageUsageRegistry,
    FileObjectReaderProvider,
    { provide: FILE_OBJECT_READER, useExisting: FileObjectReaderProvider },
    FileStorageProvider,
    OfficeTokenService,
    OfficeSessionService,
    OfficeSessionsStore,
    OfficeCommandService,
    OfficeUserDeactivatedHandler,
    // Статус редакторов в колбэке сохранения (#356) — read-порт directory,
    // без межмодульного импорта (I3).
    UserProfileProvider,
    { provide: USER_PROFILE_READER, useExisting: UserProfileProvider },
    // Текст вложений для ИИ-агента и локальный OCR (#922, #1246, #1250):
    FileTextPagesRepository,
    FileTextReaderProvider,
    { provide: FILE_TEXT_READER, useExisting: FileTextReaderProvider },
    FileTextPurgerProvider,
    { provide: FILE_TEXT_PURGER, useExisting: FileTextPurgerProvider },
    FileTextService,
    FileTextQueryService,
    FileSearchSourceProvider,
    FileOcrQueue,
    FileOcrService,
    FileOcrWorker,
    FileOcrLetterHandler,
    FileOcrVersionHandler,
    FileOcrRequestedHandler,
    OfficeCallbackService,
    DerivativesRepository,
    DerivativesQueue,
    DerivativesService,
    DerivativesWorker,
    // Периодическая уборка брошенных multipart-загрузок (#715): страховка к
    // abort'у при сбое put — жёсткое падение процесса не отменить ничем.
    StaleMultipartSweeper,
    StaleMultipartUploadsJob,
    // #1238: 30-дневная корзина файлов, ночной уборщик и админ-модуль «Хранилище».
    FilesTrashPurgeSweeper,
    FilesTrashPurgeJob,
    StorageIndexRepository,
    StorageSystemMetricsService,
    StorageIndexService,
    StorageMaintenanceQueue,
    StoragePrivacyIndexHandler,
    StorageOverviewRepository,
    StorageQueryRepository,
    StorageS3OrphansService,
    StorageCleanupService,
    StorageAdminService,
    // Порт конвертации HTML→PDF («Основной документ письма» #56): потребитель
    // — correspondence (PDF-копия тела письма), реализация — рядом с
    // конвейером производных (тот же Gotenberg).
    GotenbergConverterProvider,
    { provide: DOCUMENT_CONVERTER, useExisting: GotenbergConverterProvider },
    // Аватарки (#186): общий конвейер квадратизации для chat и directory
    // (инжект классом из @Global-модуля, как FILE_STORAGE).
    AvatarService,
    // Запуск конвейера по подтверждению вложений (#139): files слушает
    // chat.message_sent — связь модулей событием (I3).
    AttachmentSentHandler,
    LetterReceivedHandler,
    TaskAttachmentDerivativesHandler,
    // Приватность кэша текста (#922): конфиденциальность/удаление письма
    // сносит извлечённый текст (ADR-0050), иначе он остаётся at rest.
    LetterConfidentialTextHandler,
    LetterDeletedTextHandler,
    { provide: FILE_STORAGE, useExisting: FileStorageProvider },
    // Аватарки (#186): порт для chat/directory (I3 — модули не импортируют
    // друг друга), реализация — AvatarService (см. avatars/).
    { provide: AVATAR_PROCESSOR, useExisting: AvatarService },
    FilesDashboardProvider,
    FileOcrAutonomyRepository,
    FileOcrAutonomySweeper,
  ],
  exports: [
    FILE_STORAGE,
    FILE_OBJECT_READER,
    FILE_TEXT_READER,
    FILE_TEXT_PURGER,
    FileAccessRegistry,
    StorageUsageRegistry,
    AVATAR_PROCESSOR,
    DOCUMENT_CONVERTER,
  ],
})
export class FilesModule {}
