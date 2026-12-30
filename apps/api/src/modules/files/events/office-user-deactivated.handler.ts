import { Injectable } from '@nestjs/common';
import {
  CHAT_EVENTS,
  CORRESPONDENCE_EVENTS,
  DIRECTORY_EVENTS,
  FILE_EVENTS,
  PROJECT_EVENTS,
  TASK_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { AuditRepository } from '../../../core/audit/audit.repository.js';
import { OfficeCommandService } from '../office/office-command.service.js';
import { OfficeSessionsStore } from '../office/office-sessions.store.js';

interface OfficeRevocationPayload {
  userId?: string;
  userIds?: string[];
  memberIds?: string[];
  previousAssigneeId?: string | null;
  removed?: string[];
  changedUserIds?: string[];
  reason?: string;
  changes?: Array<{ userId?: string; action?: string; field?: string; to?: unknown }>;
  fileIds?: string[];
  confidential?: boolean;
  revokeSessions?: boolean;
  keepSessionId?: string;
}

/** Размер ограниченной пачки параллельных вызовов `drop` в Document Server (#1709). */
const DROP_CONCURRENCY_BATCH = 16;

/** Проверяет, что `LETTER_UPDATED` действительно перевёл письмо в `confidential: true` (#1709). */
function isLetterMarkedConfidential(p: OfficeRevocationPayload): boolean {
  const fieldChanges = (p.changes ?? []).filter((c) => typeof c.field === 'string');
  if (fieldChanges.length > 0) {
    return fieldChanges.some(
      (c) => c.field === 'confidential' && (c.to === true || c.to === 'true'),
    );
  }
  return p.confidential === true;
}

/** Выполняет обработчик пачками по `DROP_CONCURRENCY_BATCH`, пробрасывая первую ошибку. */
async function runInBatches(
  items: readonly string[],
  fn: (item: string) => Promise<void>,
): Promise<void> {
  const unique = [...new Set(items)];
  for (let i = 0; i < unique.length; i += DROP_CONCURRENCY_BATCH) {
    const batch = unique.slice(i, i + DROP_CONCURRENCY_BATCH);
    const settled = await Promise.allSettled(batch.map((item) => fn(item)));
    const firstRejected = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (firstRejected) throw firstRejected.reason;
  }
}

/** Извлекает затронутых пользователей из событий отзыва сессий/прав/участия (#1709). */
function extractAffectedUserIds(event: DomainEvent<OfficeRevocationPayload>): string[] {
  const p = event.payload ?? {};
  switch (event.type) {
    case DIRECTORY_EVENTS.USER_DEACTIVATED:
    case DIRECTORY_EVENTS.USER_SESSIONS_REVOKED:
    case DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED:
    case DIRECTORY_EVENTS.USER_PASSWORD_CHANGED:
    case CHAT_EVENTS.MEMBER_REMOVED:
      return p.userId ? [p.userId] : [];
    case DIRECTORY_EVENTS.USER_EMAIL_CHANGED:
      return p.revokeSessions === true && !p.keepSessionId && p.userId ? [p.userId] : [];
    case CHAT_EVENTS.CONVERSATION_DELETED:
      return Array.isArray(p.memberIds) ? [...new Set(p.memberIds)] : [];
    case DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED:
      return Array.isArray(p.userIds) ? [...new Set(p.userIds)] : [];
    case TASK_EVENTS.ASSIGNED:
      return p.previousAssigneeId ? [p.previousAssigneeId] : [];
    case TASK_EVENTS.PARTICIPANTS_CHANGED:
    case CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED:
      return Array.isArray(p.removed) ? [...new Set(p.removed)] : [];
    case PROJECT_EVENTS.ROSTER_SYNCED:
      return Array.isArray(p.changedUserIds) ? [...new Set(p.changedUserIds)] : [];
    case PROJECT_EVENTS.PARTICIPANTS_CHANGED: {
      // Учитываем и исключение (`removed`), и понижение/смену роли (`role_changed`, #1709).
      const affectedFromChanges = (p.changes ?? [])
        .filter((c) => (c.action === 'removed' || c.action === 'role_changed') && c.userId)
        .map((c) => c.userId!);
      if (affectedFromChanges.length > 0) return [...new Set(affectedFromChanges)];
      if (p.reason === 'visibility' && Array.isArray(p.changedUserIds)) {
        return [...new Set(p.changedUserIds)];
      }
      return [];
    }
    default:
      return [];
  }
}

/**
 * Подписчик событий отзыва доступа/сессий/файлов (#356, #1709):
 * разрывает все открытые офисные сессии (`view` и `edit`) в Document Server
 * командой `drop` при деактивации, отзыве сессий/пароля, смене прав роли,
 * исключении/понижении роли в беседе/проекте/задаче/письме, удалении беседы/письма/файла
 * и переводе сущностей в конфиденциальный/секретный режим (`FILE_EVENTS.TEXT_PURGED`).
 */
@Injectable()
export class OfficeUserDeactivatedHandler implements DomainEventHandler<OfficeRevocationPayload> {
  static readonly critical = true;
  static readonly eventTypes = [
    DIRECTORY_EVENTS.USER_DEACTIVATED,
    DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
    DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED,
    DIRECTORY_EVENTS.USER_PASSWORD_CHANGED,
    DIRECTORY_EVENTS.USER_EMAIL_CHANGED,
    DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
    CHAT_EVENTS.MEMBER_REMOVED,
    CHAT_EVENTS.CONVERSATION_DELETED,
    PROJECT_EVENTS.PARTICIPANTS_CHANGED,
    PROJECT_EVENTS.ROSTER_SYNCED,
    TASK_EVENTS.ASSIGNED,
    TASK_EVENTS.PARTICIPANTS_CHANGED,
    CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
    CORRESPONDENCE_EVENTS.LETTER_DELETED,
    CORRESPONDENCE_EVENTS.LETTER_UPDATED,
    FILE_EVENTS.TRASHED,
    FILE_EVENTS.PURGED,
    FILE_EVENTS.TEXT_PURGED,
  ] as const;

  constructor(
    private readonly sessions: OfficeSessionsStore,
    private readonly commands: OfficeCommandService,
    private readonly audit: AuditRepository,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(OfficeUserDeactivatedHandler.name);
  }

  async handle(event: DomainEvent<OfficeRevocationPayload>): Promise<void> {
    const payload = event.payload ?? {};
    if (
      event.type === FILE_EVENTS.TRASHED ||
      event.type === FILE_EVENTS.PURGED ||
      event.type === FILE_EVENTS.TEXT_PURGED ||
      event.type === CORRESPONDENCE_EVENTS.LETTER_DELETED ||
      (event.type === CORRESPONDENCE_EVENTS.LETTER_UPDATED && isLetterMarkedConfidential(payload))
    ) {
      const fileIds = Array.isArray(payload.fileIds) ? payload.fileIds : [];
      await runInBatches(fileIds, (fileId) => this.dropAllSessionsOfFile(fileId));
      return;
    }

    const userIds = extractAffectedUserIds(event);
    await runInBatches(userIds, (userId) => this.dropAllSessionsOfUser(userId));
  }

  private async dropAllSessionsOfUser(userId: string): Promise<void> {
    const keys = await this.sessions.keysOf(userId);
    if (keys.length === 0) return;

    const results = await Promise.allSettled(
      keys.map(async (documentKey) => {
        const result = await this.commands.dropUser(documentKey, userId);
        if (result === 'permanent') {
          await this.audit.append({
            actorId: null,
            action: 'files.office_drop_failed',
            entityType: 'user',
            entityId: userId,
            details: { documentKey },
          });
        }
      }),
    );
    const failed = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (failed.length > 0) {
      this.logger.warn(
        { userId, failed: failed.length, total: keys.length, err: failed[0]?.reason },
        'office sessions: drop не удался, событие будет повторено',
      );
      throw new Error('Office sessions drop failed');
    }
    await this.sessions.clear(userId);
  }

  private async dropAllSessionsOfFile(fileId: string): Promise<void> {
    const entries = await this.sessions.sessionsOfFile(fileId);
    if (entries.length === 0) return;

    const results = await Promise.allSettled(
      entries.map(async ({ userId, documentKey }) => {
        const result = await this.commands.dropUser(documentKey, userId);
        if (result === 'permanent') {
          await this.audit.append({
            actorId: null,
            action: 'files.office_drop_failed',
            entityType: 'file',
            entityId: fileId,
            details: { documentKey, userId },
          });
        }
      }),
    );
    const failed = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (failed.length > 0) {
      this.logger.warn(
        { fileId, failed: failed.length, total: entries.length, err: failed[0]?.reason },
        'office sessions: drop по файлу не удался, событие будет повторено',
      );
      throw new Error('Office file sessions drop failed');
    }
    await this.sessions.clearFileSessions(fileId);
  }
}
