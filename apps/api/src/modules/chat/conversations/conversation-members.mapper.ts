import type { ConversationMember } from '@nodus/contracts';

import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';

/** Преобразует строки участия беседы в DTO участников с профилями из справочника. */
export async function mapConversationMembers(
  rows: Array<{ userId: string; role: string; joinedAt: Date }>,
  userProfiles: UserProfileReader,
): Promise<ConversationMember[]> {
  if (rows.length === 0) return [];
  const refs = new Map(
    (await userProfiles.findRefs(rows.map((r) => r.userId))).map((r) => [r.id, r]),
  );
  return rows.flatMap((row) => {
    const user = refs.get(row.userId);
    return user
      ? [
          {
            user,
            role: row.role as ConversationMember['role'],
            joinedAt: row.joinedAt.toISOString(),
          },
        ]
      : [];
  });
}
