import { Injectable } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  DIRECTORY_EVENTS,
  type DomainEvent,
  type LetterUpdatedPayload,
  type RoleAccessChangedPayload,
} from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { LetterChatService } from './letter-chat.service.js';

/**
 * Подписчики `correspondence.*` (#55, Р10): chat узнаёт о письмах только
 * событиями (I3). Регистрация и состав участников — синхронизация беседы;
 * правка темы — обновление строки списка; удаление спама — роспуск состава
 * (sync видит roster=null). Идемпотентны: повторная доставка outbox даёт тот
 * же состав.
 */
@Injectable()
export class LetterChatSyncRunner {
  constructor(
    private readonly chat: LetterChatService,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  async run(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('chat'))) return;
    const letterId = event.payload.letterId;
    if (typeof letterId === 'string') await this.chat.sync(letterId, event.actorId);
  }
}

const handlerFor = (eventType: string) => {
  @Injectable()
  class Handler {
    static readonly eventType = eventType;
    constructor(readonly runner: LetterChatSyncRunner) {}
    handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
      return this.runner.run(event);
    }
  }
  return Handler;
};

@Injectable()
export class LetterRegisteredChatHandler extends handlerFor(
  CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
) {}
@Injectable()
export class LetterParticipantsChatHandler extends handlerFor(
  CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
) {}
@Injectable()
export class LetterDeletedChatHandler extends handlerFor(CORRESPONDENCE_EVENTS.LETTER_DELETED) {}

/** Смена стадии письма (#456, #1711): синхронизирует состав (вкл. отзыв `signedById`
 *  при возврате исходящего в черновик), `entity_closed`, `project_id` и `stageName`. */
@Injectable()
export class LetterStageChangedChatHandler {
  static readonly eventType = CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED;
  constructor(
    private readonly chat: LetterChatService,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('chat'))) return;
    const letterId = event.payload.letterId;
    if (typeof letterId === 'string') {
      await this.chat.sync(letterId, event.actorId, { touchIfUnchanged: true });
    }
  }
}

/** Поля письма, изменение которых меняет состав участников беседы (SEC-05). */
const ROSTER_FIELDS = new Set([
  'addresseeId',
  'executorId',
  'resolverId',
  'signedById',
  'confidential',
]);

/** Поля письма, отображаемые в `LetterRef` / карточке чата (#55, #1585). */
const LETTER_REF_TOUCH_FIELDS = new Set([
  'subject',
  'regNumber',
  'responseDeadline',
  'counterpartyId',
]);

/** Правка темы, реквизитов, проекта и ролей письма (#55, SEC-05, #456, #1585).
 *  Очистка кэша OCR вложений при конфиденциальности/удалении живёт в `ChatConfidentialFilesHandler`. */
@Injectable()
export class LetterUpdatedChatHandler {
  static readonly eventType = CORRESPONDENCE_EVENTS.LETTER_UPDATED;
  constructor(
    private readonly chat: LetterChatService,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('chat'))) return;
    const payload = event.payload as unknown as LetterUpdatedPayload;
    if (payload.changes?.some((change) => ROSTER_FIELDS.has(change.field))) {
      await this.chat.sync(payload.letterId, event.actorId);
    }
    if (payload.changes?.some((change) => change.field === 'projectId')) {
      await this.chat.syncEntityState(payload.letterId, event.actorId);
    }
    if (payload.changes?.some((change) => LETTER_REF_TOUCH_FIELDS.has(change.field))) {
      await this.chat.touch(payload.letterId, event.actorId);
    }
  }
}

/** Смена прав роли (SEC-18): пересинхронизируем чаты писем затронутых пользователей. */
@Injectable()
export class LetterRoleAccessChatHandler {
  static readonly eventType = DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED;
  constructor(
    private readonly chat: LetterChatService,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  async handle(event: DomainEvent<RoleAccessChangedPayload>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('chat'))) return;
    const userIds = event.payload?.userIds ?? [];
    if (userIds.length > 0) {
      await this.chat.syncForUsers(userIds, event.actorId);
    }
  }
}

/** Все провайдеры-подписчики синхронизации чата писем (#55, #456, SEC-18). */
export const LETTER_CHAT_HANDLERS = [
  LetterChatSyncRunner,
  LetterRegisteredChatHandler,
  LetterParticipantsChatHandler,
  LetterDeletedChatHandler,
  LetterStageChangedChatHandler,
  LetterUpdatedChatHandler,
  LetterRoleAccessChatHandler,
] as const;
