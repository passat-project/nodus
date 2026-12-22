import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { FILE_EVENTS, type FileVersionCreatedPayload } from '@nodus/contracts';

import { AuditRepository } from '../../../core/audit/audit.repository.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { FilesRepository } from '../files.repository.js';
import { DerivativesQueue } from '../derivatives/derivatives.queue.js';
import { ContentBlobService, type StagedBlobCandidate } from '../storage/content-blob.service.js';
import { BlobVanishedRetryError } from '../storage/file-blobs.repository.js';
import { OFFICE_CONFIG, type OfficeConfig } from './office.config.js';
import { OfficeSessionsStore } from './office-sessions.store.js';
import {
  findPreSaveSkipReason,
  isValidOfficeCallbackKey,
  resolveOfficeSaveEditors,
  verifyOfficeCallbackSender,
} from './office-callback-verify.js';
import {
  downloadOfficeSave,
  isFileEditDenied,
  officeCallbackDuplicateReason,
  recordOfficeSaveRejected,
  toLastsaveMs,
  type OfficeCallbackBody,
} from './office-save-guard.js';
import { OfficeTokenService } from './office-token.service.js';

export type { OfficeCallbackBody };

/**
 * Обработка колбэков сохранений ONLYOFFICE (#138, #1709): статус 2 (закрытие с
 * изменениями) и 6 (forcesave) скачивают собранный файл и создают новую
 * FileVersion (+ указатель file_objects + событие outbox + аудит).
 * Полезная нагрузка извлекается строго из верифицированного Bearer JWT.
 */
@Injectable()
export class OfficeCallbackService {
  constructor(
    private readonly repository: FilesRepository,
    private readonly contentBlobs: ContentBlobService,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly audit: AuditRepository,
    private readonly tokens: OfficeTokenService,
    private readonly derivativesQueue: DerivativesQueue,
    @Inject(OFFICE_CONFIG) private readonly config: OfficeConfig,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    private readonly sessions: OfficeSessionsStore,
    private readonly logger: PinoLogger,
    private readonly fileAccess: FileAccessRegistry,
  ) {
    this.logger.setContext(OfficeCallbackService.name);
  }

  /** Верифицирует `Authorization: Bearer` и возвращает подписанный payload колбэка (#1709). */
  verifySender(fileId: string, authorization: string | undefined): Promise<OfficeCallbackBody> {
    return verifyOfficeCallbackSender(this.config, this.tokens, fileId, authorization);
  }

  async handle(fileId: string, body: OfficeCallbackBody): Promise<void> {
    if (body.status === 4) {
      // Финальное закрытие без изменений: освобождаем активный ключ edit-сессии.
      await this.sessions.clearActiveEditKey(fileId, body.key);
      return;
    }
    if (body.status !== 2 && body.status !== 6) return;
    this.logger.info(
      {
        fileId,
        status: body.status,
        key: body.key,
        hasUrl: Boolean(body.url),
        lastsave: body.lastsave ?? null,
        notmodified: body.notmodified ?? null,
        forcesavetype: body.forcesavetype ?? null,
        filetype: body.filetype ?? null,
      },
      'Office save callback received',
    );

    let shouldClearActiveKey = body.status === 2;
    try {
      if (!this.config.enabled || !this.config.editEnabled) {
        this.logger.warn({ fileId, key: body.key }, 'Office save rejected: editing is disabled');
        await recordOfficeSaveRejected(this.audit, fileId, {
          key: body.key,
          reason: 'edit_disabled',
        });
        return;
      }
      if (!body.url) {
        this.logger.info({ fileId, status: body.status }, 'Office callback without url, skipped');
        return;
      }

      const file = await this.repository.findById(fileId);
      if (!file) {
        this.logger.warn({ fileId, key: body.key }, 'Office callback for missing file');
        return;
      }

      const activeEditors = await resolveOfficeSaveEditors({
        sessions: this.sessions,
        userProfiles: this.userProfiles,
        audit: this.audit,
        logger: this.logger,
        fileId: file.id,
        body,
        onUnavailable: () => {
          shouldClearActiveKey = false;
        },
      });
      if (!activeEditors) return;

      // Единая позитивная проверка `canEdit` для всех активных редакторов (#1709).
      if (await isFileEditDenied(this.fileAccess, file, activeEditors)) {
        this.logger.warn(
          { fileId, key: body.key },
          'Office save rejected: editors lack edit permission',
        );
        await recordOfficeSaveRejected(this.audit, file.id, {
          key: body.key,
          reason: 'file_immutable',
        });
        return;
      }

      const [versions, activeEditKey] = await Promise.all([
        this.repository.findVersions(file.id),
        this.sessions.getActiveEditKey(file.id),
      ]);
      const incomingLastsave = toLastsaveMs(body.lastsave);
      const nextVersion = file.version + 1;
      const skipReason = await findPreSaveSkipReason({
        fileId: file.id,
        fileVersion: file.version,
        callbackKey: body.key,
        incomingLastsave,
        activeEditKey,
        latest: versions[0],
        findNextVersion: (v) => this.repository.findVersion(file.id, v),
      });
      if (skipReason) {
        this.logger.info({ fileId, key: body.key, reason: skipReason }, 'Office callback skipped');
        return;
      }

      const downloaded = await downloadOfficeSave({
        internalUrl: this.config.internalUrl,
        url: body.url,
        fileName: file.name,
        logger: this.logger,
      });

      // Повторная проверка активности и прав редакторов после скачивания, но строго вне tx/FOR UPDATE (исключаем pool starvation, #1709).
      const freshActive = await this.userProfiles.filterActiveUserIds([...activeEditors]);
      if (freshActive.length === 0) {
        this.logger.warn(
          { fileId, key: body.key },
          'Office save rejected before commit: editors deactivated',
        );
        await recordOfficeSaveRejected(this.audit, file.id, {
          key: body.key,
          reason: 'editors_deactivated',
        });
        return;
      }
      if (await isFileEditDenied(this.fileAccess, file, freshActive)) {
        this.logger.warn(
          { fileId, key: body.key },
          'Office save rejected before commit: access revoked',
        );
        await recordOfficeSaveRejected(this.audit, file.id, {
          key: body.key,
          reason: 'file_immutable',
        });
        return;
      }

      let saveResult: { version: number } | null = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        const staged = await this.contentBlobs.stageBufferForCommit(
          downloaded.body,
          downloaded.sha256,
          {
            forceUpload: attempt > 0,
          },
        );
        try {
          const res = await this.saveUnderLock(
            file.id,
            body,
            activeEditKey,
            staged,
            downloaded.bytes,
            incomingLastsave,
            nextVersion,
          );
          await this.contentBlobs.cleanupUnusedCandidate(staged, res.usedCandidate);
          saveResult = res.outcome;
          break;
        } catch (error) {
          await this.contentBlobs.cleanupUnusedCandidate(staged, false);
          if (error instanceof BlobVanishedRetryError && attempt < 2) continue;
          throw error;
        }
      }

      if (!saveResult) return;

      this.repository.invalidateMetaCache([file.id]);
      const { version } = saveResult;
      await this.audit.append({
        actorId: null,
        action: 'files.office_save',
        entityType: 'file',
        entityId: file.id,
        details: { version, status: body.status, users: freshActive },
      });
      await this.derivativesQueue.enqueuePdf(file.id, version);
      this.logger.info({ fileId, version, status: body.status }, 'Office version saved');
    } catch (error) {
      // При временной ошибке (скачивание/staging/БД) сохраняем activeEditKey для ретрая ONLYOFFICE (#1709).
      shouldClearActiveKey = false;
      throw error;
    } finally {
      if (shouldClearActiveKey) await this.sessions.clearActiveEditKey(fileId, body.key);
    }
  }

  /**
   * Запись версии под замком строки файла (AUD-015, #866, #1451, #1504, #1709):
   * порядок захватов строго `file_objects FOR UPDATE` (`lockForSave`) →
   * `file_blobs FOR UPDATE` (`commitStagedInTx`) → `saveVersion`.
   */
  private async saveUnderLock(
    fileId: string,
    body: OfficeCallbackBody,
    activeEditKey: string | null,
    staged: StagedBlobCandidate,
    bytes: number,
    incomingLastsave: bigint | null,
    expectedVersion: number,
  ): Promise<{
    outcome: { version: number } | null;
    usedCandidate: boolean;
  }> {
    try {
      return await this.txRunner.run(async (tx) => {
        const locked = await this.repository.lockForSave(tx, fileId);
        if (!locked) {
          this.logger.warn(
            { fileId, key: body.key },
            'Office callback file disappeared during save',
          );
          return { outcome: null, usedCandidate: false };
        }
        const { file, latest } = locked;
        if (
          !isValidOfficeCallbackKey(
            file.id,
            file.version,
            body.key,
            activeEditKey,
            latest?.sourceKey,
          )
        ) {
          this.logger.info(
            { fileId, key: body.key, current: file.version },
            'Office callback outdated key',
          );
          return { outcome: null, usedCandidate: false };
        }
        const dupReason = officeCallbackDuplicateReason({
          callbackKey: body.key,
          incomingLastsave,
          currentVersion: file.version,
          expectedVersion,
          latest,
        });
        if (dupReason) {
          this.logger.info(
            { fileId, key: body.key, reason: dupReason },
            'Office callback deduplicated under lock',
          );
          return { outcome: null, usedCandidate: false };
        }
        const ensured = await this.contentBlobs.commitStagedInTx(tx, staged);
        const version = file.version + 1;
        await this.repository.saveVersion(tx, {
          fileObjectId: file.id,
          version,
          key: ensured.blob.storageKey,
          blobId: ensured.blob.id,
          size: bytes,
          mime: file.mime,
          sourceKey: body.key,
          sourceLastsave: incomingLastsave,
        });
        await this.eventBus.emit(
          tx,
          FILE_EVENTS.VERSION_CREATED,
          {
            fileId: file.id,
            version,
            size: bytes,
            mime: file.mime,
          } satisfies FileVersionCreatedPayload,
          { aggregateType: 'file', aggregateId: file.id },
        );
        return { outcome: { version }, usedCandidate: ensured.usedCandidate };
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') {
        this.logger.info({ fileId, key: body.key }, 'Office save already stored (P2002)');
        return { outcome: null, usedCandidate: false };
      }
      throw error;
    }
  }
}
