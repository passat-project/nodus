import type { PollView } from '@nodus/contracts';

import type { MemberRow } from '../conversations/conversations.repository.js';

/** Черновик опроса, собранный до вставки сообщения (ID — из JS, чтобы
 *  payload-снапшот и строки БД совпадали). */
export interface PollDraft {
  pollId: string;
  question: string;
  options: Array<{ id: string; text: string }>;
  multiple: boolean;
  anonymous: boolean;
  revote: boolean;
  closesAt: Date | null;
}

/** Строка опроса для DTO/экспорта. */
export interface PollRow {
  id: string;
  messageId: string;
  question: string;
  multiple: boolean;
  anonymous: boolean;
  revote: boolean;
  closesAt: Date | null;
  closedAt: Date | null;
  createdBy: string;
  authorId: string;
  conversationType: string;
  conversationTitle: string | null;
  conversationId: string;
  createdAt: Date;
}

export interface PollOptionRow {
  id: string;
  pollId: string;
  text: string;
  sortOrder: number;
}

export interface PollVoteRow {
  pollId: string;
  optionId: string;
  userId: string;
  createdAt: Date;
}

/** Голос одного сотрудника (для списка «кто голосовал» и Excel). */
export interface PollVoterRow {
  userId: string;
  optionIds: string[];
  votedAt: Date;
}

/** Полный снимок опроса для сборки PollView. */
export interface PollSnapshot {
  row: PollRow;
  options: PollOptionRow[];
  votes: PollVoteRow[];
}

export type PollViewWithMembers = PollView & { members: MemberRow[] };
