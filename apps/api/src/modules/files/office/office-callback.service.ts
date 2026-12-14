import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { FILE_EVENTS, type FileVersionCreatedPayload } from '@nodus/contracts';

import { AuditRepository } from '../../../core/audit/audit.repository.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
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
  downloadOfficeSave,
  isFileImmutable,
  officeCallbackDuplicateReason,
  recordOfficeSaveRejected,
  registeredEditorsCheck,
  toLastsaveMs,
} from './office-save-guard.js';
import { OfficeTokenService } from './office-token.service.js';

/** Тело колбэка документ-сервера (протокол DS, не наш контракт):
 *  api.onlyoffice.com/docs/docs-api/usage-api/callback-handler/. */
export interface OfficeCallbackBody {
  status: number;
  key: string;
  url?: string;
  filetype?: string;
  users?: string[];
  actions?: { type: number; userid: string }[];
  lastsave?: string;
  forcesavetype?: number;
  notmodified?: boolean;
  /** JWT в теле (при JWT_IN_BODY у DS); обычно токен приходит в заголовке. */
  token?: string;
}

/**
 * Обработка колбэков сохранений ONLYOFFICE (#138): статус 2 (закрытие с
 * изменениями) и 6 (forcesave) скачивают собранный файл и создают новую
 * FileVersion (+ указатель file_objects + событие outbox + аудит, одной
 * транзакцией). Дедуп: повторная доставка того же сохранения (тот же
 * document key + lastsave) не плодит версии.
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
    @Optional() private readonly fileAccess?: FileAccessRegistry,
  ) {
    this.logger.setContext(OfficeCallbackService.name);
  }

  /**
   * Проверка подписи отправителя колбэка: DS подписывает исходящие запросы
   * как { payload: <тело> } секретом движка — Bearer в заголовке (JWT_IN_BODY
   * выключен), body.token — резерв. Сверка payload.key === body.key привязывает
   * токен к документу. 401 иначе (api.onlyoffice.com/docs/docs-api/
   * additional-api/signature/request/).
   */
  async verifySender(body: OfficeCallbackBody, authorization: string | undefined): Promise<void> {
    const bearer = authorization?.replace(/^Bearer\s+/i, '');
    const decoded = await this.tokens.verify(bearer ?? body.token);
    const inner = decoded?.payload as { key?: string } | undefined;
    if (!decoded || !inner || inner.key !== body.key) {
      throw DomainException.unauthenticated('Document server token is invalid');
    }
  }

  async handle(fileId: string, body: OfficeCallbackBody): Promise<void> {
    // Наблюдаемость колбэков (репро #182): причина каждого «молчаливого»
    // выхода обязана быть видна в логе — иначе диагноз только по DS.
    if (body.status === 2 || body.status === 6) {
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
    }
    // 1/4 — открытие редактора, 4 — закрытие без изменений, 3/7 — ошибки DS:
    // подтверждаем, версии не касаются (DS повторяет, пока не получит {error:0}).
    if (body.status !== 2 && body.status !== 6) return;
    // 2 без url после forcesave — изменений с прошлого сохранения нет.
    if (!body.url) {
      this.logger.info({ fileId, status: body.status }, 'Office callback without url, skipped');
      return;
    }

    const file = await this.repository.findById(fileId);
    if (!file) {
      this.logger.warn({ fileId, key: body.key }, 'Office callback for missing file');
      return;
    }
    // Вторая линия после drop (#356, SEC-03): проверяем статус авторов из
    // `body.users` и реестра сессий — уволенный не сохранит правки.
    const check = await registeredEditorsCheck(
      this.sessions,
      this.userProfiles,
      body.key,
      body.users,
    );
    if (check.kind === 'unavailable') {
      this.logger.warn(
        { fileId, key: body.key, err: check.error },
        'Office save: session registry unavailable, editor status check skipped',
      );
    }
    if (check.kind === 'ok' && check.allDeactivated) {
      this.logger.warn(
        { fileId, key: body.key, users: check.editors },
        'Office save rejected: all registered editors are deactivated',
      );
      await recordOfficeSaveRejected(this.audit, file.id, {
        key: body.key,
        reason: 'editors_deactivated',
        editors: check.editors,
      });
      return;
    }
    // Защита неизменяемости и прав файла (#464, SEC-03): проверяем всех
    // редакторов из `body.users`, а не только `body.users[0]`.
    const actorsForAccess = body.users?.length ? body.users : [file.ownerId];
    if (await isFileImmutable(this.fileAccess, file.id, actorsForAccess)) {
      this.logger.warn(
        { fileId, key: body.key },
        'Office save rejected: file is immutable in its domain context',
      );
      await recordOfficeSaveRejected(this.audit, file.id, {
        key: body.key,
        reason: 'file_immutable',
      });
      return;
    }
    const versions = await this.repository.findVersions(file.id);
    const latest = versions[0];

    // Сессия DS живёт под документ-ключом. После forcesave DS продолжает
    // редактирование под ТЕМ ЖЕ ключом, хотя текущая версия уже ушла вперёд:
    // принимаем колбэки ключа текущей версии И ключа, породившего её.
    const currentKey = `${file.id}.v${file.version}`;
    const continuesLatest = latest?.sourceKey === body.key;
    if (body.key !== currentKey && !continuesLatest) {
      this.logger.info(
        { fileId, key: body.key, current: file.version },
        'Office callback for outdated document key',
      );
      return;
    }

    const incomingLastsave = toLastsaveMs(body.lastsave);
    const storedLastsave = latest?.sourceLastsave ?? null;
    if (
      latest?.sourceKey === body.key &&
      incomingLastsave !== null &&
      storedLastsave === incomingLastsave
    ) {
      this.logger.info({ fileId, key: body.key }, 'Office callback deduplicated (same lastsave)');
      return; // повторная доставка того же сохранения (forcesave → закрытие)
    }

    const nextVersion = file.version + 1;
    // Идемпотентность приёмника (I7): lastsave-дедуп выше не покрывает ретраи
    // DS без lastsave. Быстрая проверка до скачивания; авторитетный дедуп и
    // номер версии считаются в транзакции под замком строки файла (AUD-015).
    const existing = await this.repository.findVersion(file.id, nextVersion);
    // Тот же ключ документа — не всегда повтор: DS продолжает сессию под прежним
    // ключом (forcesave), и параллельный колбэк с ДРУГИМ lastsave — отдельное
    // сохранение, которое просто обогнало нас между чтением `file` и этой
    // проверкой (флак #1392-семейства: вторая версия терялась). Повтором считаем
    // совпадение lastsave либо отсутствие lastsave у входящего колбэка.
    if (
      existing?.sourceKey === body.key &&
      (incomingLastsave === null || existing.sourceLastsave === incomingLastsave)
    ) {
      this.logger.info(
        { fileId: file.id, version: nextVersion },
        'Office save already stored (unique-key dedup)',
      );
      return;
    }
    // Скачивание документа из DS и подготовка CAS-кандидата выполняются ВНЕ транзакции
    // (замок `file_objects FOR UPDATE` не держим на время сети). Copy-on-Write (Р4, #1504):
    // старый блоб остаётся нетронутым для всех остальных копий файла.
    const downloaded = await downloadOfficeSave({
      internalUrl: this.config.internalUrl,
      url: body.url,
      fileName: file.name,
      logger: this.logger,
    });

    let saveResult: { version: number } | { rejected: 'immutable' } | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const staged = await this.contentBlobs.stageBufferForCommit(
        downloaded.body,
        downloaded.sha256,
        { forceUpload: attempt > 0 },
      );
      try {
        const res = await this.saveUnderLock(
          file.id,
          body,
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
        // Редкая гонка fast-path: active-блоб был удалён конкурентным purge до входа в tx —
        // повторяем цикл с принудительной заливкой буфера в SILO (без S3 I/O в tx).
        if (error instanceof BlobVanishedRetryError && attempt < 2) {
          continue;
        }
        throw error;
      }
    }

    if (!saveResult || 'rejected' in saveResult) {
      if (saveResult && 'rejected' in saveResult) {
        await recordOfficeSaveRejected(this.audit, file.id, {
          key: body.key,
          reason: 'file_immutable',
        });
      }
      return;
    }

    // Сбрасываем metaCache СТРОГО ПОСЛЕ COMMIT транзакции сохранения версии (фикс F3).
    this.repository.invalidateMetaCache([file.id]);

    const savedVersion = saveResult.version;
    await this.audit.append({
      actorId: null,
      action: 'files.office_save',
      entityType: 'file',
      entityId: file.id,
      details: { version: savedVersion, status: body.status, users: body.users ?? [] },
    });
    // Конвейер производных (#139): новая версия → перегенерация PDF-копии
    // (очередь; best-effort — не блокирует подтверждение колбэка).
    await this.derivativesQueue.enqueuePdf(file.id, savedVersion);
    this.logger.info(
      { fileId, version: savedVersion, status: body.status },
      'Office version saved',
    );
  }

  /**
   * Запись версии под замком строки файла (AUD-015, #866, #1451, #1504):
   * порядок захватов строго `file_objects FOR UPDATE` (`lockForSave`) →
   * `file_blobs FOR UPDATE` (`commitStagedInTx`) → `saveVersion`.
   */
  private async saveUnderLock(
    fileId: string,
    body: OfficeCallbackBody,
    staged: StagedBlobCandidate,
    bytes: number,
    incomingLastsave: bigint | null,
    expectedVersion: number,
  ): Promise<{
    outcome: { version: number } | { rejected: 'immutable' } | null;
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
        const actorsForAccess = body.users?.length ? body.users : [file.ownerId];
        if (await isFileImmutable(this.fileAccess, file.id, actorsForAccess)) {
          this.logger.warn(
            { fileId, key: body.key },
            'Office save rejected under lock: file became immutable',
          );
          return { outcome: { rejected: 'immutable' as const }, usedCandidate: false };
        }
        const currentKey = `${file.id}.v${file.version}`;
        const continuesLatest = latest?.sourceKey === body.key;
        if (body.key !== currentKey && !continuesLatest) {
          this.logger.info(
            { fileId, key: body.key, current: file.version },
            'Office callback for outdated document key (fresh state)',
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
        const payload: FileVersionCreatedPayload = {
          fileId: file.id,
          version,
          size: bytes,
          mime: file.mime,
        };
        await this.eventBus.emit(tx, FILE_EVENTS.VERSION_CREATED, payload, {
          aggregateType: 'file',
          aggregateId: file.id,
        });
        return { outcome: { version }, usedCandidate: ensured.usedCandidate };
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') {
        this.logger.info(
          { fileId, key: body.key },
          'Office save already stored (unique-version conflict)',
        );
        return { outcome: null, usedCandidate: false };
      }
      throw error;
    }
  }
}
