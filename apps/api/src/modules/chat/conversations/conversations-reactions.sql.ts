import { Prisma } from '../../../generated/prisma/client.js';

/**
 * Число непросмотренных реакций на сообщения пользователя в беседе (#1845):
 * обслуживается составным индексом `(recipient_id, conversation_id, message_seq)`.
 * Вынесено из `conversations-list.select.ts` (I5).
 */
export const UNREAD_REACTIONS_LATERAL = (userId: string): Prisma.Sql => Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT COUNT(*)::int AS unread_reactions_count
    FROM unread_message_reactions urx
    JOIN messages urm ON urm.id = urx.message_id
    WHERE NOT cm.hidden
      AND urx.recipient_id = ${userId}::uuid
      AND urx.conversation_id = c.id
      AND urm.deleted_at IS NULL
      AND NOT urm.obliterated
  ) ur ON true`;
