import { createReadStream } from 'node:fs';

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  ErrorCode,
  LETTER_LIMITS,
  type AuthUser,
  type LetterDetail,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FILE_STORAGE, type FileStorage } from '../../../core/ports/file-storage.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { canViewLetter, letterAccessOf } from '../access/letter-access.js';
import { isLetterHiddenBySecretProject } from '../access/letter-secret-project-access.js';
import { LetterAudienceService } from '../events/letter-audience.service.js';
import { LetterAttachmentsRepository } from './letter-attachments.repository.js';
import type { UploadedLetterFile } from './letters-manual-create.service.js';
import { LettersQueryService } from './letters-query.service.js';
import { LettersRepository } from './letters.repository.js';

/** Роль загружаемого файла в карточку исходящего письма (#464). */
export type OutgoingAttachmentUploadRole = 'main' | 'attachment' | 'signed_scan';

/**
 * Управление файлами исходящего письма (#464):
 * - загрузка/замена основного документа (`main`) и приложений (`attachment`)
 *   в «Черновике» автором и участниками обсуждения;
 * - загрузка/замена скана бумажной подписи (`signed_scan`) канцелярией
 *   после регистрации;
 * - удаление вложений с очисткой объектного хранилища best-effort.
 */
@Injectable()
export class LettersAttachmentsService {
  constructor(
    private readonly repo: LettersRepository,
    private readonly attachmentsRepo: LetterAttachmentsRepository,
    private readonly query: LettersQueryService,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Optional() private readonly audience?: LetterAudienceService,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  /** `POST /letters/:id/attachments` — загрузка основного документа, приложений или скана подписи. */
  async upload(
    user: AuthUser,
    letterId: string,
    role: OutgoingAttachmentUploadRole,
    parts: readonly UploadedLetterFile[],
  ): Promise<LetterDetail> {
    if (parts.length === 0) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'At least one file is required');
    }
    if ((role === 'main' || role === 'signed_scan') && parts.length > 1) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Only one file is allowed for this role',
        { role },
      );
    }
    const row = await this.query.visibleRow(user, letterId);
    const participants = await this.repo.participants(letterId);
    this.assertCanModifyRole(user, row, participants, role);

    const existing = await this.repo.attachments(letterId);
    const replaceCount =
      role === 'main' || role === 'signed_scan'
        ? existing.filter((a) => a.role === role).length
        : 0;
    if (existing.length - replaceCount + parts.length > LETTER_LIMITS.files) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Too many files', {
        max: LETTER_LIMITS.files,
      });
    }

    const saved: string[] = [];
    let replacedFileIds: string[] = [];
    try {
      for (const part of parts) {
        const { fileId } = await this.storage.save(
          { ownerId: user.id, name: part.name, mime: part.mime, size: part.size },
          createReadStream(part.path),
        );
        saved.push(fileId);
      }

      await this.txRunner.run(async (tx) => {
        await this.repo.lock(tx, letterId);
        const fresh = await this.repo.findDetailById(letterId, tx);
        if (
          !fresh ||
          fresh.deletedAt !== null ||
          (await isLetterHiddenBySecretProject(user, fresh.projectId, this.projects, tx))
        ) {
          throw DomainException.notFound('Letter not found');
        }
        const freshParticipants = await this.repo.participants(letterId, tx);
        // Перепроверяем видимость под замком строки с учётом актуальных участников.
        if (
          !canViewLetter(
            user,
            fresh,
            new Set(freshParticipants.map((participant) => participant.userId)),
          )
        ) {
          throw DomainException.notFound('Letter not found');
        }
        // Повторная проверка под замком строки: защита от гонки с выходом из черновика
        // и с параллельными загрузками сверх лимита `LETTER_LIMITS.files`.
        this.assertCanModifyRole(user, fresh, freshParticipants, role);
        const beforeTx = await this.repo.attachments(letterId, tx);
        const txReplaceCount =
          role === 'main' || role === 'signed_scan'
            ? beforeTx.filter((a) => a.role === role).length
            : 0;
        if (beforeTx.length - txReplaceCount + saved.length > LETTER_LIMITS.files) {
          throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Too many files', {
            max: LETTER_LIMITS.files,
          });
        }

        if (role === 'main' || role === 'signed_scan') {
          replacedFileIds = await this.attachmentsRepo.deleteByRole(tx, letterId, role);
        }
        const current = await this.repo.attachments(letterId, tx);
        let nextOrder = current.length > 0 ? Math.max(...current.map((a) => a.sortOrder)) + 1 : 0;
        for (const fileId of saved) {
          await this.attachmentsRepo.add(tx, {
            letterId,
            fileId,
            role,
            sortOrder: role === 'main' ? 0 : nextOrder++,
          });
        }
        // Считаем маршрутизацию по актуальному `fresh` под FOR UPDATE (защита от TOCTOU).
        const routing = this.audience ? await this.audience.routingFor(fresh, tx) : {};
        await this.eventBus.emit(
          tx,
          CORRESPONDENCE_EVENTS.LETTER_ATTACHMENT_UPLOADED,
          { letterId, role, fileIds: saved, ...routing },
          { actorId: user.id, aggregateType: 'letter', aggregateId: letterId },
        );
        await this.eventBus.emit(
          tx,
          CORRESPONDENCE_EVENTS.LETTER_UPDATED,
          {
            letterId,
            changes: [{ field: `attachment.${role}`, from: null, to: saved.length }],
            ...routing,
          },
          { actorId: user.id, aggregateType: 'letter', aggregateId: letterId },
        );
      });
    } catch (error) {
      await this.storage.remove(saved).catch(() => undefined);
      throw error;
    }

    if (replacedFileIds.length > 0) {
      await this.storage.remove(replacedFileIds).catch(() => undefined);
    }
    return this.query.detail(user, letterId);
  }

  /** `DELETE /letters/:id/attachments/:attachmentId` — удаление вложения в черновике или скана. */
  async remove(user: AuthUser, letterId: string, attachmentId: string): Promise<LetterDetail> {
    const row = await this.query.visibleRow(user, letterId);
    const target = await this.attachmentsRepo.findById(letterId, attachmentId);
    if (!target) throw DomainException.notFound('Attachment not found');
    const role = target.role as OutgoingAttachmentUploadRole;
    if (role !== 'main' && role !== 'attachment' && role !== 'signed_scan') {
      throw new DomainException(ErrorCode.LETTER_NOT_EDITABLE, 'Attachment is not deletable');
    }
    const participants = await this.repo.participants(letterId);
    this.assertCanModifyRole(user, row, participants, role);

    let removedFileId: string | null = null;
    await this.txRunner.run(async (tx) => {
      await this.repo.lock(tx, letterId);
      const fresh = await this.repo.findDetailById(letterId, tx);
      if (
        !fresh ||
        fresh.deletedAt !== null ||
        (await isLetterHiddenBySecretProject(user, fresh.projectId, this.projects, tx))
      ) {
        throw DomainException.notFound('Letter not found');
      }
      const freshParticipants = await this.repo.participants(letterId, tx);
      if (
        !canViewLetter(
          user,
          fresh,
          new Set(freshParticipants.map((participant) => participant.userId)),
        )
      ) {
        throw DomainException.notFound('Letter not found');
      }
      const found = await this.attachmentsRepo.findById(letterId, attachmentId, tx);
      if (!found) return;
      const freshRole = found.role as OutgoingAttachmentUploadRole;
      if (freshRole !== 'main' && freshRole !== 'attachment' && freshRole !== 'signed_scan') {
        throw new DomainException(ErrorCode.LETTER_NOT_EDITABLE, 'Attachment is not deletable');
      }
      this.assertCanModifyRole(user, fresh, freshParticipants, freshRole);
      await this.attachmentsRepo.delete(tx, found.id);
      removedFileId = found.fileId;
      const routing = this.audience ? await this.audience.routingFor(fresh, tx) : {};
      await this.eventBus.emit(
        tx,
        CORRESPONDENCE_EVENTS.LETTER_UPDATED,
        {
          letterId,
          changes: [{ field: `attachment.${freshRole}`, from: attachmentId, to: null }],
          ...routing,
        },
        { actorId: user.id, aggregateType: 'letter', aggregateId: letterId },
      );
    });
    if (removedFileId) {
      await this.storage.remove([removedFileId]).catch(() => undefined);
    }
    return this.query.detail(user, letterId);
  }

  /** Проверка права изменять файл указанной роли у письма. */
  private assertCanModifyRole(
    user: AuthUser,
    row: {
      direction: string;
      createdBy: string;
      registeredAt: Date | null;
      systemState: string;
      addresseeId: string | null;
      registrarId: string | null;
      confidential: boolean;
      signMethod: string | null;
    },
    participants: readonly { userId: string; role: string }[],
    role: OutgoingAttachmentUploadRole,
  ): void {
    const isParticipant =
      participants.some((p) => p.userId === user.id) || row.addresseeId === user.id;
    const isDiscussionMember = participants.some(
      (p) => p.userId === user.id && p.role === 'participant',
    );
    const access = letterAccessOf(user, row, isParticipant, isDiscussionMember);
    const allowed = role === 'signed_scan' ? access.canUploadSignedScan : access.canEditFiles;
    if (!allowed) {
      throw new DomainException(ErrorCode.LETTER_NOT_EDITABLE, 'Letter files are not editable');
    }
  }
}
