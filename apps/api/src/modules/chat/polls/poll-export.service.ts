import { Inject, Injectable, Optional } from '@nestjs/common';
import writeExcelFile, { type Sheet } from 'write-excel-file/node';

import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  USER_PROFILE_READER,
  type UserExportProfile,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { safeFileName } from '../../../core/http/safe-file-name.js';
import { companyTimeZone } from '../../../core/time/company-time.js';
import {
  PROJECT_CHAT_READER,
  type ProjectChatReader,
} from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import { MessagesRepository } from '../messages/messages.repository.js';
import { assertProjectConversationAccess } from '../messages/project-conversation-access.helper.js';
import {
  assertTaskConversationAccess,
  normalizeTaskChatActor,
  type TaskChatActor,
} from '../messages/task-conversation-access.helper.js';
import { buildPollView } from './poll-dto.js';
import { autoFilterFeature, columnLetter } from './poll-export-format.js';
import { S, groupVoters, nonVotersData, summaryData, votesData } from './poll-export-sheets.js';
import { PollsRepository } from './polls.repository.js';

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
    // #1714: синхронная проверка видимости задачи для бесед `type === 'task'`.
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    // #2038: синхронная проверка видимости проекта для проектных бесед.
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projectChat?: ProjectChatReader,
  ) {}

  async build(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    messageId: string,
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const actor = normalizeTaskChatActor(actorOrUserId);
    const userId = actor.id;
    const membership = await this.conversations.findMembership(conversationId, userId);
    if (!membership) throw DomainException.notFound('Conversation not found');
    await assertTaskConversationAccess(this.conversations, this.taskChat, conversationId, actor);
    await assertProjectConversationAccess(
      this.conversations,
      this.projectChat,
      conversationId,
      actor,
    );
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
    // Голоса — из того же снимка, что «Итоги»: два чтения могли разойтись.
    const voters = groupVoters(snapshot.votes);
    const voterIds = new Set(voters.map((voter) => voter.userId));
    // «Не голосовали» — только действующие: уволенные в знаменатель и список
    // не попадают (войти не могут), а проголосовавшие выбывшие — попадают.
    const activeIds = new Set(
      await this.userProfiles.filterActiveUserIds(members.map((member) => member.userId)),
    );
    const nonVoterIds = [...activeIds].filter((id) => !voterIds.has(id));
    const participantsCount = new Set([...voterIds, ...nonVoterIds]).size;
    // Анонимный опрос не должен даже в память тянуть профили голосующих.
    const profileIds = snapshot.row.anonymous
      ? [...new Set([snapshot.row.authorId, userId])]
      : [...new Set([...voterIds, ...nonVoterIds, snapshot.row.authorId, userId])];
    const profiles = await this.userProfiles.findExportProfiles(profileIds);
    const byId = new Map(profiles.map((profile) => [profile.id, profile]));
    // Реально выведенные строки «Не голосовали»: профиль мог быть удалён —
    // диапазон автофильтра не должен выходить за данные.
    const nonVoterProfiles = nonVoterIds
      .map((id) => byId.get(id))
      .filter((profile): profile is UserExportProfile => profile !== undefined);
    const exportedAt = new Date();

    const sheets: Array<Sheet<Buffer>> = [
      {
        sheet: S.exportSheetSummary,
        data: summaryData(
          snapshot,
          view,
          participantsCount,
          voters.length,
          byId,
          userId,
          exportedAt,
        ),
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

    // Сводка — отчёт, а не таблица: автофильтра на ней нет (сортировка
    // задевала бы подписи выгрузки). Таблицы голосов — только с данными;
    // в анонимном опросе единственный лист «Итоги», поэтому фильтров нет (#1350).
    const filterRanges = snapshot.row.anonymous
      ? []
      : [
          null,
          voters.length > 0
            ? {
                sheetName: S.exportSheetVotes,
                range: `A1:${columnLetter(6 + view.options.length)}${1 + voters.length}`,
              }
            : null,
          nonVoterProfiles.length > 0
            ? {
                sheetName: S.exportSheetNonVoters,
                range: `A1:D${1 + nonVoterProfiles.length}`,
              }
            : null,
        ];
    const buffer = await writeExcelFile(sheets, {
      fontFamily: 'Segoe UI',
      fontSize: 11,
      features: filterRanges.some(Boolean) ? [autoFilterFeature(filterRanges)] : [],
    }).toBuffer();
    const date = new Intl.DateTimeFormat('ru-RU', {
      timeZone: companyTimeZone(),
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(exportedAt);
    // Переводы строк в имени файла ломают заголовок; режем по код-пойнтам,
    // чтобы не разорвать суррогатную пару (эмодзи).
    const shortQuestion = [...snapshot.row.question.replace(/\s+/g, ' ').trim()]
      .slice(0, 60)
      .join('')
      .replace(/[\\/:*?"<>|]/g, '-');
    const fileName = safeFileName(`${S.exportFilePrefix} — ${shortQuestion} — ${date}.xlsx`);
    return { buffer, fileName };
  }
}
