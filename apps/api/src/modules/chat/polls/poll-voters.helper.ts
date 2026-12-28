import type { PollVotersResult } from '@nodus/contracts';

import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { MemberRow } from '../conversations/conversations.repository.js';
import { fallbackRef } from '../messages/message-reply-preview.js';
import type { PollSnapshot } from './poll.types.js';

/**
 * Собирает детерминированный список проголосовавших и не голосовавших активных участников беседы
 * из уже загруженного снимка опроса (вынесено из `PollsService`, I5 ≤ 300 строк).
 */
export async function buildPollVotersResult(
  snapshot: PollSnapshot,
  members: readonly MemberRow[],
  userProfiles: UserProfileReader,
): Promise<PollVotersResult> {
  const optionOrder = new Map(snapshot.options.map((option, index) => [option.id, index]));
  const grouped = new Map<string, { userId: string; optionIds: string[]; votedAt: Date }>();
  for (const vote of snapshot.votes) {
    const existing = grouped.get(vote.userId);
    if (existing) {
      existing.optionIds.push(vote.optionId);
      if (vote.createdAt.getTime() > existing.votedAt.getTime()) {
        existing.votedAt = vote.createdAt;
      }
    } else {
      grouped.set(vote.userId, {
        userId: vote.userId,
        optionIds: [vote.optionId],
        votedAt: vote.createdAt,
      });
    }
  }
  const voters = [...grouped.values()];
  const voterIds = new Set(voters.map((voter) => voter.userId));
  // «Не голосовали» — только действующие участники беседы (как в Excel, #1359).
  const activeIds = await userProfiles.filterActiveUserIds(members.map((member) => member.userId));
  const nonVoterIds = activeIds.filter((id) => !voterIds.has(id));
  const refs = await userProfiles.findRefs([...new Set([...voterIds, ...nonVoterIds])]);
  const byId = new Map(refs.map((ref) => [ref.id, ref]));
  const items = voters
    .map((voter) => ({
      user: byId.get(voter.userId) ?? fallbackRef(voter.userId),
      optionIds: [...voter.optionIds].sort(
        (a, b) => (optionOrder.get(a) ?? 0) - (optionOrder.get(b) ?? 0),
      ),
      votedAt: voter.votedAt.toISOString(),
    }))
    .sort((a, b) => a.user.displayName.localeCompare(b.user.displayName, 'ru'));
  const nonVoters = nonVoterIds
    .map((id) => byId.get(id))
    .filter((ref): ref is NonNullable<typeof ref> => ref !== undefined)
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'ru'));
  return { items, total: items.length, nonVoters };
}
