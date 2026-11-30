import { Inject, Injectable } from '@nestjs/common';
import { ui, type PollView } from '@nodus/contracts';
import writeExcelFile, { type Cell, type Sheet, type SheetData } from 'write-excel-file/node';

import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  USER_PROFILE_READER,
  type UserExportProfile,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { safeFileName } from '../../../core/http/safe-file-name.js';
import { companyTimeZone } from '../../../core/time/company-time.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import { MessagesRepository } from '../messages/messages.repository.js';
import { buildPollView } from './poll-dto.js';
import { PollsRepository } from './polls.repository.js';
import type { PollSnapshot } from './poll.types.js';

const S = ui.chat.poll;

/**
 * Excel-выгрузка результатов опроса (#1121): листы «Итоги», «Голоса» и
 * «Не голосовали» (последние два — только для открытого опроса). Права:
 * автор или админ/владелец беседы (в личной — автор); каждое скачивание
 * пишется в аудит контроллером. Анонимный опрос не раскрывает имён даже
 * автору — в выгрузке только цифры.
 */
@Injectable()
export class PollExportService {
  constructor(
    private readonly polls: PollsRepository,
    private readonly messages: MessagesRepository,
    private readonly conversations: ConversationsRepository,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
  ) {}

  async build(
    userId: string,
    conversationId: string,
    messageId: string,
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const membership = await this.conversations.findMembership(conversationId, userId);
    if (!membership) throw DomainException.notFound('Conversation not found');
    const message = await this.messages.findByIdInConversation(conversationId, messageId);
    if (!message || message.deletedAt) throw DomainException.notFound('Message not found');
    const snapshot = await this.polls.snapshotForMessage(messageId);
    if (!snapshot) throw DomainException.notFound('Poll not found');

    const canExport =
      snapshot.row.authorId === userId ||
      (snapshot.row.conversationType !== 'direct' &&
        (membership.role === 'owner' || membership.role === 'admin'));
    if (!canExport) {
      throw DomainException.forbidden('Only the author or a chat admin can export the poll');
    }

    const members = await this.conversations.listMembers([conversationId]);
    const view = buildPollView(snapshot, userId, members);
    const voters = await this.polls.voters(snapshot.row.id);
    const voterIds = new Set(voters.map((voter) => voter.userId));
    const nonVoterIds = members.map((member) => member.userId).filter((id) => !voterIds.has(id));
    const profileIds = [...new Set([...voterIds, ...nonVoterIds, snapshot.row.authorId, userId])];
    const profiles = await this.userProfiles.findExportProfiles(profileIds);
    const byId = new Map(profiles.map((profile) => [profile.id, profile]));
    // Реально выведенные строки «Не голосовали»: профиль мог быть удалён —
    // диапазон автофильтра не должен выходить за данные.
    const nonVoterProfiles = nonVoterIds
      .map((id) => byId.get(id))
      .filter((profile): profile is UserExportProfile => profile !== undefined);

    const sheets: Array<Sheet<Buffer>> = [
      {
        sheet: S.exportSheetSummary,
        data: summaryData(snapshot, view, members.length, voters.length, byId, userId),
        columns: [{ width: 46 }, { width: 18 }, { width: 12 }],
      },
    ];
    if (!snapshot.row.anonymous) {
      sheets.push(
        {
          sheet: S.exportSheetVotes,
          data: votesData(snapshot, view, voters, byId),
          columns: [
            { width: 5 },
            { width: 30 },
            { width: 24 },
            { width: 24 },
            ...view.options.map(() => ({ width: 12 })),
            { width: 34 },
            { width: 18 },
          ],
          stickyRowsCount: 1,
        },
        {
          sheet: S.exportSheetNonVoters,
          data: nonVotersData(nonVoterProfiles),
          columns: [{ width: 5 }, { width: 30 }, { width: 24 }, { width: 24 }],
          stickyRowsCount: 1,
        },
      );
    }

    const buffer = await writeExcelFile(sheets, {
      features: [
        autoFilterFeature([
          `A11:C${11 + view.options.length}`,
          snapshot.row.anonymous
            ? null
            : `A1:${columnLetter(6 + view.options.length)}${1 + voters.length}`,
          snapshot.row.anonymous ? null : `A1:D${1 + nonVoterProfiles.length}`,
        ]),
      ],
    }).toBuffer();
    const date = new Intl.DateTimeFormat('ru-RU', {
      timeZone: companyTimeZone(),
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(new Date());
    const fileName = safeFileName(
      `${S.exportFilePrefix} — ${snapshot.row.question.slice(0, 60).replace(/[\\/:*?"<>|]/g, '-')} — ${date}.xlsx`,
    );
    return { buffer, fileName };
  }
}

function summaryData(
  snapshot: PollSnapshot,
  view: PollView,
  membersCount: number,
  votersCount: number,
  byId: Map<string, UserExportProfile>,
  exporterId: string,
): SheetData {
  const author = byId.get(snapshot.row.authorId);
  const exporter = byId.get(exporterId);
  const typeLabel = view.multiple ? S.exportMultiple : S.exportSingle;
  const modeLabel = view.anonymous ? S.exportAnonymous : S.exportOpenVotes;
  const status = view.closed
    ? S.exportClosed
    : view.closesAt
      ? `${S.exportOpen} · ${S.closesAt(formatDateTime(new Date(view.closesAt)))}`
      : S.exportOpen;

  const rows: SheetData = [
    [titleCell(S.exportTitle), null, null],
    [{ ...textCell(view.question), fontWeight: 'bold', columnSpan: 3 }, null, null],
    [],
    [labelCell(S.exportChat), textCell(conversationLabel(snapshot)), null],
    [labelCell(S.exportAuthor), textCell(author?.displayName ?? '—'), null],
    [labelCell(S.exportCreated), textCell(formatDateTime(snapshot.row.createdAt)), null],
    [labelCell(S.exportStatus), textCell(status), null],
    [labelCell(S.exportType), textCell(`${typeLabel} · ${modeLabel}`), null],
    [labelCell(S.exportVoted), textCell(`${votersCount} из ${membersCount}`), null],
    [],
    [headerCell(S.exportOption), headerCell(S.exportVotes), headerCell(S.exportShare)],
    ...view.options.map((option): Cell[] => [
      textCell(option.text),
      numberCell(option.votes),
      {
        value: view.totalVoters > 0 ? option.votes / view.totalVoters : 0,
        type: Number,
        format: '0.0%',
        align: 'right',
      },
    ]),
    [],
  ];

  if (view.multiple) rows.push([textCell(S.exportMultipleNote), null, null]);
  if (view.anonymous) rows.push([textCell(S.exportAnonymousNote), null, null]);
  if (view.multiple || view.anonymous) rows.push([]);

  rows.push(
    [labelCell(S.exportExportedBy), textCell(exporter?.displayName ?? '—'), null],
    [labelCell(S.exportExportedAt), textCell(formatDateTime(new Date())), null],
  );
  return rows;
}

function votesData(
  snapshot: PollSnapshot,
  view: PollView,
  voters: Array<{ userId: string; optionIds: string[]; votedAt: Date }>,
  byId: Map<string, UserExportProfile>,
): SheetData {
  const optionById = new Map(view.options.map((option) => [option.id, option]));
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
    const chosen = voter.optionIds
      .map((id) => optionById.get(id)?.text ?? '')
      .filter(Boolean)
      .join(', ');
    rows.push([
      numberCell(index + 1),
      textCell(profile?.displayName ?? '—'),
      textCell(profile?.departmentName ?? ''),
      textCell(profile?.positionName ?? ''),
      ...view.options.map((option) => numberCell(voter.optionIds.includes(option.id) ? 1 : 0)),
      textCell(chosen),
      textCell(formatDateTime(voter.votedAt)),
    ]);
  });
  if (sorted.length === 0) rows.push([textCell(S.noVotes)]);
  return rows;
}

function nonVotersData(profiles: UserExportProfile[]): SheetData {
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
      numberCell(index + 1),
      textCell(profile.displayName),
      textCell(profile.departmentName ?? ''),
      textCell(profile.positionName ?? ''),
    ]);
  });
  if (sorted.length === 0) rows.push([textCell(S.exportAllVoted)]);
  return rows;
}

function conversationLabel(snapshot: PollSnapshot): string {
  if (snapshot.row.conversationTitle) return snapshot.row.conversationTitle;
  switch (snapshot.row.conversationType) {
    case 'direct':
      return S.exportDirect;
    case 'project_channel':
      return S.exportProjectChannel;
    case 'task':
      return S.exportTask;
    case 'letter':
      return S.exportLetter;
    default:
      return S.exportGroup;
  }
}

function autoFilterFeature(ranges: Array<string | null>) {
  return {
    files: {
      transform: {
        'xl/worksheets/sheet{id}.xml': {
          transform: (
            content: string,
            _options: unknown,
            { sheetIndex }: { sheetIndex: number },
          ) => {
            const range = ranges[sheetIndex];
            if (!range) return content;
            // autoFilter — после sheetData и до mergeCells (порядок OOXML).
            return content.replace('</sheetData>', `</sheetData><autoFilter ref="${range}"/>`);
          },
        },
      },
    },
  };
}

/** Номер колонки 1-based → буква Excel (1 → A, 27 → AA). */
function columnLetter(index: number): string {
  let value = index;
  let letters = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    value = Math.floor((value - 1) / 26);
  }
  return letters;
}

function formatDateTime(at: Date): string {
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: companyTimeZone(),
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(at);
}

function titleCell(value: string): Cell {
  return { value, fontWeight: 'bold', fontSize: 16 };
}

function labelCell(value: string): Cell {
  return { value, fontWeight: 'bold', textColor: '#4B5563' };
}

function headerCell(value: string): Cell {
  return {
    value,
    fontWeight: 'bold',
    backgroundColor: '#F1F3F5',
    borderStyle: 'thin',
    borderColor: '#D0D7DE',
    wrap: true,
  };
}

function textCell(value: string): Cell {
  return { value, wrap: true };
}

function numberCell(value: number): Cell {
  return { value, type: Number, align: 'right' };
}
