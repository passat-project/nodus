import type { PollView, UserRef } from '@nodus/contracts';

import type { MemberRow } from '../conversations/conversations.repository.js';
import { fallbackRef } from '../messages/message-reply-preview.js';
import { MAX_POLL_OPTIONS, MAX_POLL_OPTIONS_PER_USER } from './poll-rules.js';
import type { PollSnapshot } from './poll.types.js';

/** Максимум аватаров в шапке опроса и у каждого варианта (#1359). */
const MAX_SAMPLE_VOTERS = 3;

/**
 * Собрать ID пользователей для батч-загрузки профилей голосующих (#1359):
 * убирает N+1 HTTP-запросов `GET /poll/voters` из ленты чата. Для анонимных
 * опросов ничего не собирает — профили голосующих даже не читаются из БД.
 */
export function collectPollVoterIds(polls: ReadonlyMap<string, PollSnapshot>): Set<string> {
  const ids = new Set<string>();
  for (const snapshot of polls.values()) {
    if (snapshot.row.anonymous) continue;
    const recent = new Set<string>();
    const perOption = new Map<string, Set<string>>();
    for (const vote of snapshot.votes) {
      if (recent.size < MAX_SAMPLE_VOTERS && !recent.has(vote.userId)) {
        recent.add(vote.userId);
        ids.add(vote.userId);
      }
      let bucket = perOption.get(vote.optionId);
      if (!bucket) {
        bucket = new Set<string>();
        perOption.set(vote.optionId, bucket);
      }
      if (bucket.size < MAX_SAMPLE_VOTERS && !bucket.has(vote.userId)) {
        bucket.add(vote.userId);
        ids.add(vote.userId);
      }
    }
  }
  return ids;
}

/**
 * Сборка динамического DTO опроса (#1121, #1359): счётчики, «мой голос»,
 * права зрителя, аватары последних проголосовавших (`recentVoters`) и
 * проголосовавших по вариантам (`sampleVoters`). Статический вопрос/варианты —
 * в payload сообщения, здесь только состояние.
 */
export function buildPollView(
  snapshot: PollSnapshot,
  viewerId: string,
  members: readonly MemberRow[],
  refs?: ReadonlyMap<string, UserRef>,
): PollView {
  const { row, options, votes } = snapshot;
  const now = Date.now();
  const closed = row.closedAt !== null || (row.closesAt !== null && row.closesAt.getTime() <= now);
  const optionOrder = new Map(options.map((option, index) => [option.id, index]));
  const myVotes = votes.filter((vote) => vote.userId === viewerId);
  // Детерминированный порядок выбранных вариантов по sortOrder (I7).
  const myOptionIds = [...new Set(myVotes.map((vote) => vote.optionId))].sort(
    (a, b) => (optionOrder.get(a) ?? 0) - (optionOrder.get(b) ?? 0),
  );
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
  const allowAddOptions = row.allowAddOptions && !row.anonymous;
  // Свой вариант: участник открытого неанонимного опроса с включённой
  // настройкой в пределах лимитов (12 всего, 3 от одного человека, #1359).
  const canAddOption =
    isMember &&
    !closed &&
    allowAddOptions &&
    options.length < MAX_POLL_OPTIONS &&
    options.filter((option) => option.createdById === viewerId).length < MAX_POLL_OPTIONS_PER_USER;
  // I8: распределение отдаём только тем, кому оно положено — закрытый опрос,
  // уже голосовавший, автор или админ. Остальные видят лишь число голосов.
  const resultsVisible = closed || myOptionIds.length > 0 || isAuthor || isModerator;

  const counts = new Map<string, number>();
  const sampleVoterIdsByOption = new Map<string, string[]>();
  const recentVoterIds: string[] = [];
  const seenRecent = new Set<string>();

  for (const vote of votes) {
    counts.set(vote.optionId, (counts.get(vote.optionId) ?? 0) + 1);
    if (!row.anonymous) {
      if (recentVoterIds.length < MAX_SAMPLE_VOTERS && !seenRecent.has(vote.userId)) {
        seenRecent.add(vote.userId);
        recentVoterIds.push(vote.userId);
      }
      if (resultsVisible) {
        const list = sampleVoterIdsByOption.get(vote.optionId) ?? [];
        if (list.length < MAX_SAMPLE_VOTERS && !list.includes(vote.userId)) {
          list.push(vote.userId);
          sampleVoterIdsByOption.set(vote.optionId, list);
        }
      }
    }
  }
  const mine = new Set(myOptionIds);
  const toRef = (userId: string): UserRef => refs?.get(userId) ?? fallbackRef(userId);

  return {
    pollId: row.id,
    question: row.question,
    options: options.map((option) => ({
      id: option.id,
      text: option.text,
      votes: resultsVisible ? (counts.get(option.id) ?? 0) : 0,
      mine: resultsVisible && mine.has(option.id),
      sampleVoters:
        resultsVisible && !row.anonymous && refs
          ? (sampleVoterIdsByOption.get(option.id) ?? []).map(toRef)
          : [],
    })),
    multiple: row.multiple,
    anonymous: row.anonymous,
    revote: row.revote,
    allowAddOptions,
    closesAt: row.closesAt?.toISOString() ?? null,
    closedAt: row.closedAt?.toISOString() ?? null,
    closed,
    totalVoters,
    totalVotes: resultsVisible ? votes.length : 0,
    recentVoters: !row.anonymous && refs ? recentVoterIds.map(toRef) : [],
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
