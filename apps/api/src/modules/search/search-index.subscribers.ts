import { Injectable } from '@nestjs/common';
import {
  CHAT_EVENTS,
  CORRESPONDENCE_EVENTS,
  DIRECTORY_EVENTS,
  FILE_EVENTS,
  KB_EVENTS,
  PROJECT_EVENTS,
  TASK_EVENTS,
  type DomainEvent,
} from '@nodus/contracts';

import { SearchIndexRunner } from './search-index.handlers.js';

/** Один класс-подписчик на группу типов событий (диспетчер читает `eventTypes`, #556). */
const handlerFor = (name: string, eventTypes: readonly string[]) => {
  @Injectable()
  class Handler {
    static readonly eventTypes = eventTypes;
    constructor(readonly runner: SearchIndexRunner) {}
    handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
      return this.runner.run(event);
    }
  }
  Object.defineProperty(Handler, 'name', { value: name });
  return Handler;
};

/** События задач, требующие точечной переиндексации документа задачи (#952, #1794). */
export const SIMPLE_TASK_INDEX_EVENTS = new Set<string>([
  TASK_EVENTS.CREATED,
  TASK_EVENTS.ASSIGNED,
  TASK_EVENTS.PARTICIPANTS_CHANGED,
  TASK_EVENTS.STAGE_CHANGED,
  TASK_EVENTS.STATUS_CHANGED,
  TASK_EVENTS.TYPE_CHANGED,
]);

/** Подписчик событий задач для актуализации поисковой проекции. */
export const SearchIndexTaskHandler = handlerFor('SearchIndexTaskHandler', [
  ...SIMPLE_TASK_INDEX_EVENTS,
  TASK_EVENTS.UPDATED,
  TASK_EVENTS.DELETED,
  TASK_EVENTS.ATTACHMENT_ADDED,
  TASK_EVENTS.ATTACHMENT_REMOVED,
  TASK_EVENTS.ATTACHMENT_UPDATED,
]);

/** Подписчик событий сообщений чата для актуализации поисковой проекции. */
export const SearchIndexMessageHandler = handlerFor('SearchIndexMessageHandler', [
  CHAT_EVENTS.CONVERSATION_DELETED,
  CHAT_EVENTS.MESSAGE_SENT,
  CHAT_EVENTS.MESSAGE_EDITED,
  CHAT_EVENTS.MESSAGE_DELETED,
  CHAT_EVENTS.POLL_EDITED,
  CHAT_EVENTS.VOICE_TRANSCRIBED,
]);

/** Подписчик событий писем и OCR вложений для актуализации поисковой проекции. */
export const SearchIndexLetterHandler = handlerFor('SearchIndexLetterHandler', [
  CORRESPONDENCE_EVENTS.LETTER_RECEIVED,
  CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
  CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED,
  CORRESPONDENCE_EVENTS.LETTER_SENT,
  CORRESPONDENCE_EVENTS.LETTER_UPDATED,
  CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
  CORRESPONDENCE_EVENTS.LETTER_RELATIONS_CHANGED,
  CORRESPONDENCE_EVENTS.LETTER_DELETED,
  FILE_EVENTS.TEXT_EXTRACTED,
  FILE_EVENTS.TEXT_PURGED,
  FILE_EVENTS.VERSION_CREATED,
  FILE_EVENTS.TRASHED,
  FILE_EVENTS.RESTORED,
  FILE_EVENTS.PURGED,
]);

/** Подписчик событий проектов и папок структуры для актуализации поисковой проекции (#1395). */
export const SearchIndexProjectHandler = handlerFor('SearchIndexProjectHandler', [
  PROJECT_EVENTS.CREATED,
  PROJECT_EVENTS.UPDATED,
  PROJECT_EVENTS.NODE_CREATED,
  PROJECT_EVENTS.NODE_UPDATED,
  PROJECT_EVENTS.NODE_DELETED,
]);

/** Подписчик событий справочника сотрудников/подразделений/должностей. */
export const SearchIndexDirectoryHandler = handlerFor('SearchIndexDirectoryHandler', [
  DIRECTORY_EVENTS.USER_CREATED,
  DIRECTORY_EVENTS.USER_UPDATED,
  DIRECTORY_EVENTS.USER_DEACTIVATED,
  DIRECTORY_EVENTS.USER_ACTIVATED,
  DIRECTORY_EVENTS.USER_DELETED,
  DIRECTORY_EVENTS.DEPARTMENT_UPDATED,
  DIRECTORY_EVENTS.DEPARTMENT_ARCHIVED,
  DIRECTORY_EVENTS.DEPARTMENT_DELETED,
  DIRECTORY_EVENTS.POSITION_UPDATED,
  DIRECTORY_EVENTS.POSITION_DELETED,
]);

/** Подписчик событий модуля «База знаний» для актуализации поисковой проекции (#1208). */
export const SearchIndexKbHandler = handlerFor('SearchIndexKbHandler', [
  KB_EVENTS.PAGE_CREATED,
  KB_EVENTS.PAGE_UPDATED,
  KB_EVENTS.PAGE_PUBLISHED,
  KB_EVENTS.PAGE_MOVED,
  KB_EVENTS.PAGE_ARCHIVED,
  KB_EVENTS.PAGE_RESTORED,
  KB_EVENTS.PAGE_DELETED,
  KB_EVENTS.SPACE_ARCHIVED,
  KB_EVENTS.SPACE_RESTORED,
  KB_EVENTS.SPACE_UPDATED,
]);
