import { z } from 'zod';

import { conversationListItemSchema, messageSchema } from './chat.schemas.js';
import { projectNodeChatRefSchema } from './project-space.schemas.js';

/**
 * Контракты ответов ленивых чатов папок проекта (`project_node`, #456):
 * вынесены отдельно от `project-space.schemas.ts`, чтобы не создавать
 * циклический импорт с `chat.schemas.ts`.
 */

/** Ответ `GET /chat/conversations/by-project/:projectId/nodes/:nodeId`:
 *  если сообщений ещё не было, `conversation === null` (пустая беседа не создаётся). */
export const projectNodeConversationResultSchema = z.object({
  conversation: conversationListItemSchema.nullable(),
  node: projectNodeChatRefSchema,
});
export type ProjectNodeConversationResult = z.infer<typeof projectNodeConversationResultSchema>;

/** Ответ `POST /chat/conversations/by-project/:projectId/nodes/:nodeId/messages`:
 *  атомарно созданная (или найденная) беседа папки и первое отправленное сообщение. */
export const sendProjectNodeMessageResultSchema = z.object({
  conversation: conversationListItemSchema,
  message: messageSchema,
  replayed: z.boolean(),
});
export type SendProjectNodeMessageResult = z.infer<typeof sendProjectNodeMessageResultSchema>;
