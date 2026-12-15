import { Injectable } from '@nestjs/common';
import { DIRECTORY_EVENTS, type DomainEvent } from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { CompanyChatsRepository } from './company-chats.repository.js';
import { CompanyChatsService } from './company-chats.service.js';

type CompanyChatHandlerMethod = 'joined' | 'left';

/**
 * Раннер событий `directory.user.*` для общекорпоративных чатов (#1590),
 * гейтится флагом `chat` по I3/I6.
 */
@Injectable()
export class CompanyChatHandlerRunner {
  constructor(
    private readonly service: CompanyChatsService,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  /** Выполняет обработчик события каталога сотрудников, если модуль чата включён. */
  async run(
    method: CompanyChatHandlerMethod,
    event: DomainEvent<Record<string, unknown>>,
  ): Promise<void> {
    if (!(await this.featureFlags.isEnabled('chat'))) return;
    const { userId } = event.payload as { userId?: string };
    if (typeof userId !== 'string') return;
    if (method === 'joined') {
      await this.service.handleUserJoined(userId, event.actorId, event.id);
      return;
    }
    await this.service.handleUserLeft(userId, event.actorId);
  }
}

const handlerFor = (eventType: string, method: CompanyChatHandlerMethod) => {
  @Injectable()
  class Handler {
    static readonly eventType = eventType;
    constructor(readonly runner: CompanyChatHandlerRunner) {}
    handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
      return this.runner.run(method, event);
    }
  }
  return Handler;
};

/** Новый сотрудник создан сразу активным (#1590): зачислить в корпоративные чаты. */
@Injectable()
export class CompanyUserCreatedChatHandler extends handlerFor(
  DIRECTORY_EVENTS.USER_CREATED,
  'joined',
) {}

/** Принято приглашение или восстановлен уволенный сотрудник (#1590): зачислить и поприветствовать. */
@Injectable()
export class CompanyUserActivatedChatHandler extends handlerFor(
  DIRECTORY_EVENTS.USER_ACTIVATED,
  'joined',
) {}

/** Деактивация (увольнение) сотрудника (#1590): молча удалить из корпоративных чатов. */
@Injectable()
export class CompanyUserDeactivatedChatHandler extends handlerFor(
  DIRECTORY_EVENTS.USER_DEACTIVATED,
  'left',
) {}

/** Удаление неактивированного черновика сотрудника (#1590): зачистка на случай консистентности. */
@Injectable()
export class CompanyUserDeletedChatHandler extends handlerFor(
  DIRECTORY_EVENTS.USER_DELETED,
  'left',
) {}

/** Провайдеры синхронизации общекорпоративных чатов для `ChatModule` (#1590). */
export const COMPANY_CHAT_PROVIDERS = [
  CompanyChatsRepository,
  CompanyChatsService,
  CompanyChatHandlerRunner,
  CompanyUserCreatedChatHandler,
  CompanyUserActivatedChatHandler,
  CompanyUserDeactivatedChatHandler,
  CompanyUserDeletedChatHandler,
] as const;
