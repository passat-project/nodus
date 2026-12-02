import type { PollView } from '@nodus/contracts';

import type { MemberRow } from '../conversations/conversations.repository.js';
import { MAX_POLL_OPTIONS, MAX_POLL_OPTIONS_PER_USER } from './poll-rules.js';
import type { PollSnapshot } from './poll.types.js';

/**
 * Сборка динамического DTO опроса (#1121): счётчики, «мой голос», права
 * зрителя. Статический вопрос/варианты — в payload сообщения, здесь только
 * состояние. Права: голос — членство; закрытие/выгрузка — автор или
 * админ/владелец беседы (в личной переписке — только автор); правка — автор
 * до первого голоса.
 */
export function buildPollView(
  snapshot: PollSnapshot,
  viewerId: string,
  members: readonly MemberRow[],
): PollView {
  const { row, options, votes } = snapshot;
  const now = Date.now();
  const closed = row.closedAt !== null || (row.closesAt !== null && row.closesAt.getTime() <= now);
  const myVotes = votes.filter((vote) => vote.userId === viewerId);
  const myOptionIds = [...new Set(myVotes.map((vote) => vote.optionId))];
  const totalVoters = new Set(votes.map((vote) => vote.userId)).size;
  const viewerRole = members.find((member) => member.userId === viewerId)?.role ?? null;
  const isMember = viewerRole !== null;
  const isAuthor = row.authorId === viewerId;
  // В личной переписке админов нет: закрывает и выгружает только автор.
  const isModerator =
    row.conversationType !== 'direct' && (viewerRole === 'owner' || viewerRole === 'admin');
  const canClose = isAuthor || isModerator;
  const canExport = canClose;
  const canVote = isMember && !closed && (myOptionIds.length === 0 || row.revote);
  const canEdit = isAuthor && !closed && totalVoters === 0;
  // Свой вариант: любой участник открытого опроса в пределах лимитов
  // (12 всего, 3 от одного человека) — кнопка в UI не врёт (#1121).
  const canAddOption =
    isMember &&
    !closed &&
    options.length < MAX_POLL_OPTIONS &&
    options.filter((option) => option.createdById === viewerId).length < MAX_POLL_OPTIONS_PER_USER;
  // I8: распределение отдаём только тем, кому оно положено — закрытый опрос,
  // уже голосовавший, автор или админ. Остальные видят лишь число голосов.
  const resultsVisible = closed || myOptionIds.length > 0 || isAuthor || isModerator;

  const counts = new Map<string, number>();
  for (const vote of votes) counts.set(vote.optionId, (counts.get(vote.optionId) ?? 0) + 1);
  const mine = new Set(myOptionIds);

  return {
    pollId: row.id,
    question: row.question,
    options: options.map((option) => ({
      id: option.id,
      text: option.text,
      votes: resultsVisible ? (counts.get(option.id) ?? 0) : 0,
      mine: resultsVisible && mine.has(option.id),
    })),
    multiple: row.multiple,
    anonymous: row.anonymous,
    revote: row.revote,
    closesAt: row.closesAt?.toISOString() ?? null,
    closedAt: row.closedAt?.toISOString() ?? null,
    closed,
    totalVoters,
    totalVotes: resultsVisible ? votes.length : 0,
    resultsVisible,
    membersCount: members.length,
    myOptionIds,
    canVote,
    canClose,
    canEdit,
    canExport,
    canAddOption,
  };
}
