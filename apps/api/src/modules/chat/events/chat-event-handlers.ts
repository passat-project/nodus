import { ChatConfidentialFilesHandler } from './chat-confidential-files.handler.js';
import { FileVersionHandler } from './file-version.handler.js';
import { UserDeactivatedChatHandler } from './user-deactivated-chat.handler.js';

/** Группа системных обработчиков событий модуля `chat` (файлы, версии, деактивация). */
export const CHAT_EVENT_HANDLERS = [
  ChatConfidentialFilesHandler,
  FileVersionHandler,
  UserDeactivatedChatHandler,
] as const;
