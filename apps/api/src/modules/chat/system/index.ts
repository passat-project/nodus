import { GroupSystemMessagesHandler } from './group-system-messages.handler.js';
import { LetterSystemMessagesHandler } from './letter-system-messages.handler.js';
import { ProjectSystemMessagesHandler } from './project-system-messages.handler.js';
import { SystemMessageService } from './system-message.service.js';
import { TaskSystemMessagesHandler } from './task-system-messages.handler.js';

/** Провайдеры подсистемы системных сообщений `kind = 'system'` для `ChatModule` (#733, #313). */
export const SYSTEM_MESSAGE_PROVIDERS = [
  SystemMessageService,
  GroupSystemMessagesHandler,
  TaskSystemMessagesHandler,
  LetterSystemMessagesHandler,
  ProjectSystemMessagesHandler,
] as const;
