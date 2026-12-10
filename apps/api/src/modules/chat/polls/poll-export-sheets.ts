import type { PollView } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import type { Cell, SheetData } from 'write-excel-file/node';

import type { UserExportProfile } from '../../../core/ports/user-profile.port.js';
import {
  TONE,
  formatDateTime,
  headerCell,
  labelCell,
  markCell,
  optionCountCell,
  optionShareCell,
  optionTextCell,
  questionCell,
  tableNumberCell,
  tableTextCell,
  textCell,
  titleCell,
  valueCell,
} from './poll-export-format.js';
import type { PollSnapshot, PollVoteRow } from './poll.types.js';

export const S = ui.chat.poll;

/** Голоса снимка → строки «кто голосовал» (один пользователь — один набор). */
export function groupVoters(votes: PollVoteRow[]): Array<{
  userId: string;
  optionIds: string[];
  votedAt: Date;
}> {
  const map = new Map<string, { userId: string; optionIds: string[]; votedAt: Date }>();
  for (const vote of votes) {
    const existing = map.get(vote.userId);
    if (existing) {
      existing.optionIds.push(vote.optionId);
      if (vote.createdAt.getTime() > existing.votedAt.getTime()) {
        existing.votedAt = vote.createdAt;
      }
    } else {
      map.set(vote.userId, {
        userId: vote.userId,
        optionIds: [vote.optionId],
        votedAt: vote.createdAt,
      });
    }
  }
  return [...map.values()];
}

export function summaryData(
  snapshot: PollSnapshot,
  view: PollView,
  membersCount: number,
  votersCount: number,
  byId: Map<string, UserExportProfile>,
  exporterId: string,
  exportedAt: Date,
): SheetData {
  const author = byId.get(snapshot.row.authorId);
  const exporter = byId.get(exporterId);
  const typeLabel = view.multiple ? S.exportMultiple : S.exportSingle;
  const modeLabel = view.anonymous ? S.exportAnonymous : S.exportOpenVotes;
  const closedAt = snapshot.row.closedAt ?? (view.closed ? snapshot.row.closesAt : null);
  const status = view.closed
    ? closedAt
      ? `${S.exportClosed} · ${formatDateTime(closedAt)}`
      : S.exportClosed
    : view.closesAt
      ? `${S.exportOpen} · ${S.closesAt(formatDateTime(new Date(view.closesAt)))}`
      : S.exportOpen;

  const rows: SheetData = [
    [titleCell(S.exportTitle), null, null],
    [questionCell(view.question), null, null],
    [],
    [labelCell(S.exportChat), valueCell(conversationLabel(snapshot)), null],
    [labelCell(S.exportAuthor), valueCell(author?.displayName ?? '—'), null],
    [labelCell(S.exportCreated), valueCell(formatDateTime(snapshot.row.createdAt)), null],
    [labelCell(S.exportStatus), valueCell(status), null],
    [labelCell(S.exportType), valueCell(`${typeLabel} · ${modeLabel}`), null],
    [labelCell(S.exportVoted), valueCell(`${votersCount} из ${membersCount}`, true), null],
    [],
    [headerCell(S.exportOption), headerCell(S.exportVotes), headerCell(S.exportShare)],
    ...view.options.map((option): Cell[] => [
      optionTextCell(option.text),
      optionCountCell(option.votes),
      optionShareCell(view.totalVoters > 0 ? option.votes / view.totalVoters : 0),
    ]),
    [],
  ];

  if (view.multiple) {
    rows.push([
      textCell(S.exportMultipleNote, undefined, { color: TONE.muted, italic: true }),
      null,
      null,
    ]);
  }
  if (view.anonymous) {
    rows.push([
      textCell(S.exportAnonymousNote, undefined, { color: TONE.muted, italic: true }),
      null,
      null,
    ]);
  }
  if (view.multiple || view.anonymous) rows.push([]);

  rows.push(
    [labelCell(S.exportExportedBy), valueCell(exporter?.displayName ?? '—'), null],
    [labelCell(S.exportExportedAt), valueCell(formatDateTime(exportedAt)), null],
  );
  return rows;
}

export function votesData(
  snapshot: PollSnapshot,
  view: PollView,
  voters: Array<{ userId: string; optionIds: string[]; votedAt: Date }>,
  byId: Map<string, UserExportProfile>,
): SheetData {
  const optionById = new Map(view.options.map((option) => [option.id, option]));
  const optionOrder = new Map(view.options.map((option, index) => [option.id, index]));
  const rows: SheetData = [
    [
      headerCell(S.exportNumber),
      headerCell(S.exportName),
      headerCell(S.exportDepartment),
      headerCell(S.exportPosition),
      ...view.options.map((option) => headerCell(option.text)),
      headerCell(S.exportChosen),
      headerCell(S.exportTime),
    ],
  ];
  const sorted = [...voters].sort((a, b) => {
    const left = byId.get(a.userId)?.displayName ?? '';
    const right = byId.get(b.userId)?.displayName ?? '';
    return left.localeCompare(right, 'ru');
  });
  sorted.forEach((voter, index) => {
    const profile = byId.get(voter.userId);
    const chosen = [...voter.optionIds]
      .sort((a, b) => (optionOrder.get(a) ?? 0) - (optionOrder.get(b) ?? 0))
      .map((id) => optionById.get(id)?.text ?? '')
      .filter(Boolean)
      .join(', ');
    rows.push([
      tableNumberCell(index + 1),
      tableTextCell(profile?.displayName ?? '—'),
      tableTextCell(profile?.departmentName ?? '', { color: TONE.muted }),
      tableTextCell(profile?.positionName ?? '', { color: TONE.muted }),
      ...view.options.map((option) => markCell(voter.optionIds.includes(option.id))),
      tableTextCell(chosen),
      tableTextCell(formatDateTime(voter.votedAt), { color: TONE.muted }),
    ]);
  });
  if (sorted.length === 0) {
    rows.push([textCell(S.noVotes, undefined, { color: TONE.muted, columnSpan: 4 })]);
  }
  return rows;
}

export function nonVotersData(profiles: UserExportProfile[]): SheetData {
  const rows: SheetData = [
    [
      headerCell(S.exportNumber),
      headerCell(S.exportName),
      headerCell(S.exportDepartment),
      headerCell(S.exportPosition),
    ],
  ];
  const sorted = [...profiles].sort((a, b) => a.displayName.localeCompare(b.displayName, 'ru'));
  sorted.forEach((profile, index) => {
    rows.push([
      tableNumberCell(index + 1),
      tableTextCell(profile.displayName),
      tableTextCell(profile.departmentName ?? '', { color: TONE.muted }),
      tableTextCell(profile.positionName ?? '', { color: TONE.muted }),
    ]);
  });
  if (sorted.length === 0) {
    rows.push([textCell(S.exportAllVoted, undefined, { color: TONE.muted, columnSpan: 4 })]);
  }
  return rows;
}

function conversationLabel(snapshot: PollSnapshot): string {
  if (snapshot.row.conversationTitle) return snapshot.row.conversationTitle;
  switch (snapshot.row.conversationType) {
    case 'direct':
      return S.exportDirect;
    case 'project_channel':
      return S.exportProjectChannel;
    case 'project_chat':
      return ui.chat.projectSpace.projectChat;
    case 'project_node':
      return ui.chat.projectSpace.projectNodeChat;
    case 'task':
      return S.exportTask;
    case 'letter':
      return S.exportLetter;
    default:
      return S.exportGroup;
  }
}
