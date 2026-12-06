import { z } from 'zod';

import { userRefSchema } from '../directory/user-ref.schema.js';

/**
 * Подсказка приглашения не-участников после @упоминания в чате задачи или письма (#440):
 * отдаётся только в ответе POST отправки сообщения; в ленте и WS отсутствует.
 */
export const messageMentionInviteSchema = z.object({
  entityType: z.enum(['task', 'letter']),
  entityId: z.uuid(),
  users: z.array(userRefSchema).min(1),
  canInvite: z.boolean(),
});

/** Тип подсказки приглашения не-участников после @упоминания. */
export type MessageMentionInvite = z.infer<typeof messageMentionInviteSchema>;
