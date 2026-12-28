import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import {
  CHAT_EVENTS,
  CHAT_SYSTEM_AUTHOR_ID,
  workflowStepMessagePayloadSchema,
  type DomainEvent,
  type StepMessageBlock,
  type WorkflowStepMessagePayload,
} from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import {
  TASK_ORIGIN_READER,
  type TaskOriginReader,
} from '../../tasks/ports/task-origin-reader.port.js';
import {
  TASK_PROJECT_READER,
  type TaskProjectReader,
} from '../../tasks/ports/task-project-reader.port.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import { ConversationMembersRepository } from '../conversations/conversation-members.repository.js';
import { participantRoster } from '../conversations/participant-roster.js';
import { LetterChatService } from '../letter-chat/letter-chat.service.js';
import { MessageDtoMapper } from '../messages/message-dto.mapper.js';
import { MessagesWriteRepository } from '../messages/messages-write.repository.js';
import { ProjectChatService } from '../project-chat/project-chat.service.js';
import { VaultWriteRepository } from '../vault/vault-write.repository.js';
import { TaskChatService } from './task-chat.service.js';

/**
 * Шаг «Написать в чат» (#634, #1966): `workflow.step_message` пишет
 * сообщение-блок `kind='step_message'` в чат записи (`record_chat`: беседа
 * задачи или письма) или в канал проекта записи (`project_channel`). Автор —
 * нажавший (у правила — владелец правила, если он состоит в беседе, иначе
 * системный актор `CHAT_SYSTEM_AUTHOR_ID`, без добавления владельца в состав
 * беседы и без подмены на случайного участника), текст сообщения — текст шага,
 * payload — данные блока (кнопка/правило, дискриминатор `source` и
 * запись-источник). Итог «записи события» (#463, `attach: 'event_result'`) —
 * цитата задачи-поручения в `eventResult` блока, снимком на момент события
 * (порт `TASK_ORIGIN_READER`). Идемпотентность — `client_message_id` из id
 * события: повторная доставка outbox не дублирует строку.
 *
 * Беседа и канал создаются лениво тем же `sync`, что у остальных блоков
 * (запись удалена — sync вернёт null, шаг молча пропускается); для ручной
 * кнопки (`via.kind === 'step'`) автор вне состава беседы блок не пишет
 * (канон #741) — сообщение ушло бы в чужую переписку. Пропуски пишутся
 * warn-логом: шаг настроен, но писать некуда.
 */
@Injectable()
export class WorkflowStepMessageService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly taskChat: TaskChatService,
    private readonly letterChat: LetterChatService,
    private readonly projectChat: ProjectChatService,
    private readonly writes: MessagesWriteRepository,
    private readonly mapper: MessageDtoMapper,
    private readonly conversations: ConversationsRepository,
    private readonly memberships: ConversationMembersRepository,
    private readonly vault: VaultWriteRepository,
    private readonly eventBus: EventBus,
    private readonly featureFlags: FeatureFlagService,
    @Inject(TASK_PROJECT_READER) private readonly tasks: TaskProjectReader,
    @Inject(TASK_ORIGIN_READER) private readonly origins: TaskOriginReader,
    @Inject(LETTER_CHAT_READER) private readonly letters: LetterChatReader,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(WorkflowStepMessageService.name);
  }

  async post(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('chat'))) return;
    const parsed = workflowStepMessagePayloadSchema.safeParse(event.payload);
    if (!parsed.success) {
      this.logger.warn(
        { eventId: event.id, err: parsed.error },
        'chat: payload шага «Написать в чат» не разобрался — сообщение не пишем',
      );
      return;
    }
    const payload = parsed.data;
    const target = await this.conversationFor(payload);
    if (!target) return;
    await this.txRunner.run((tx) =>
      this.write(tx, target.conversationId, event, payload, target.targetProjectId),
    );
  }

  /** Беседа шага: чат записи или канал проекта (+ id целевого проекта для проверки eventResult); null — писать некуда. */
  private async conversationFor(
    payload: WorkflowStepMessagePayload,
  ): Promise<{ conversationId: string; targetProjectId: string | null } | null> {
    // Для системного сентинела передаём null в sync-метаданные, не подставляя его в акторы событий.
    const syncActorId = payload.authorId === CHAT_SYSTEM_AUTHOR_ID ? null : payload.authorId;
    // Для проекта чат записи и канал проекта совпадают — пишем в канал этого проекта (#856).
    if (payload.recordKind === 'project') {
      const conversationId = await this.projectChat.sync(payload.recordId, syncActorId);
      return conversationId ? { conversationId, targetProjectId: payload.recordId } : null;
    }
    if (payload.to === 'record_chat') {
      const conversationId =
        payload.recordKind === 'task'
          ? await this.taskChat.sync(payload.recordId, syncActorId)
          : await this.letterChat.sync(payload.recordId, syncActorId);
      if (!conversationId) {
        this.logger.warn(
          { recordKind: payload.recordKind, recordId: payload.recordId },
          'chat: шаг «Написать в чат» — чата записи нет (запись удалена или без участников)',
        );
        return null;
      }
      return { conversationId, targetProjectId: null };
    }
    // Канал проекта: проект записи спрашиваем у владельца данных — у задачи
    // и у письма свой read-порт (письмо проекта наружу иначе не отдаёт).
    // Для защиты от утечки в общий канал (SEC-11) конфиденциальные записи и
    // задачи ограниченных типов отсекаются через `publicProjectIdOf`.
    // Fail-closed: без `publicProjectIdOf` канал проекта не публикуется (защита SEC-11).
    const projectId =
      payload.recordKind === 'task'
        ? this.tasks.publicProjectIdOf
          ? await this.tasks.publicProjectIdOf(payload.recordId)
          : null
        : this.letters.publicProjectIdOf
          ? await this.letters.publicProjectIdOf(payload.recordId)
          : null;
    if (!projectId) {
      this.logger.warn(
        { recordKind: payload.recordKind, recordId: payload.recordId },
        'chat: шаг «Написать в чат» — запись без открытого проекта или скрыта грифом/типом',
      );
      return null;
    }
    const conversationId = await this.projectChat.sync(projectId, syncActorId);
    return conversationId ? { conversationId, targetProjectId: projectId } : null;
  }

  private async write(
    tx: TransactionClient,
    conversationId: string,
    event: DomainEvent<Record<string, unknown>>,
    payload: WorkflowStepMessagePayload,
    targetProjectId: string | null,
  ): Promise<void> {
    let authorId = payload.authorId;
    const roster = await participantRoster(this.conversations, conversationId, authorId, tx);
    if (payload.via.kind === 'rule') {
      // Автоматическое правило (#1966): допуск владельца уже проверен воркером
      // (`canOwnerRunOnProjectHost`), беседа принадлежит записи правила. Если
      // в беседе нет живых участников — писать некому. Если владелец правила
      // не состоит в беседе (или правило без владельца) — пишем системно от
      // `CHAT_SYSTEM_AUTHOR_ID`, не добавляя владельца в участники задачи и не
      // подменяя автора случайным участником беседы.
      if (roster.members.length === 0) {
        this.logger.warn(
          { recordKind: payload.recordKind, recordId: payload.recordId, conversationId },
          'chat: сообщение правила не записано — беседа без участников',
        );
        return;
      }
      if (!roster.isMember) {
        authorId = CHAT_SYSTEM_AUTHOR_ID;
      }
    } else if (!roster.isMember) {
      // Предохранитель для ручных кнопок (#741): нажавший вне состава беседы
      // в чужую переписку не пишет.
      this.logger.warn(
        { recordKind: payload.recordKind, recordId: payload.recordId, authorId },
        'chat: сообщение шага не записано — автор вне беседы',
      );
      return;
    }
    const members = roster.members;
    const eventResult = await this.eventResultOf(payload, tx, targetProjectId);
    const seq = await this.writes.allocateSeqs(conversationId, 1, tx);
    const clientMessageId = `workflow-step:${event.id}`;
    // Идемпотентность правила при смене состава беседы (#1966): при redelivery
    // владелец мог войти в беседу или выйти из неё, сменив эффективного автора
    // между `payload.authorId` и `CHAT_SYSTEM_AUTHOR_ID`. Под блокировкой строки
    // беседы (`allocateSeqs`) проверяем альтернативного автора до вставки.
    if (payload.via.kind === 'rule' && payload.authorId !== CHAT_SYSTEM_AUTHOR_ID) {
      const otherAuthorId =
        authorId === CHAT_SYSTEM_AUTHOR_ID ? payload.authorId : CHAT_SYSTEM_AUTHOR_ID;
      if (await this.writes.findExisting(otherAuthorId, clientMessageId, tx)) return;
    }
    const inserted = await this.writes.insertMessage(
      {
        id: randomUUID(),
        conversationId,
        seq,
        authorId,
        clientMessageId,
        text: payload.text,
        kind: 'step_message',
        payload: {
          kind: 'step_message',
          text: payload.text,
          buttonName: (payload.via.kind === 'step'
            ? payload.via.buttonName
            : payload.via.ruleName
          ).slice(0, 60),
          source: payload.via.kind,
          sourceKind: payload.via.sourceKind,
          sourceId: payload.via.sourceId,
          ...(eventResult ? { eventResult } : {}),
        },
        replyToId: null,
        replySnapshot: null,
        threadRootId: null,
        fwd: null,
        urgent: false,
        mentionedUserIds: [],
        everMentionedUserIds: [],
        createdAt: new Date(),
      },
      tx,
    );
    if (!inserted) return; // повтор доставки: сообщение уже в ленте

    await this.vault.applyMessageSent(tx, inserted, [], inserted.text);
    await this.writes.touchLastMessageAt(conversationId, tx);
    await this.memberships.revealHidden(conversationId, tx);

    const message = await this.mapper.toFreshDto(inserted, {
      viewerId: authorId,
      members,
      replyOriginal: null,
      attachments: [],
      tx,
    });
    await this.eventBus.emit(
      tx,
      CHAT_EVENTS.MESSAGE_SENT,
      {
        conversationId,
        messageId: inserted.id,
        seq: Number(inserted.seq),
        authorId,
        threadRootId: null,
        forwarded: false,
        urgent: false,
        mentionedUserIds: [],
        message,
      },
      {
        actorId: authorId === CHAT_SYSTEM_AUTHOR_ID ? null : authorId,
        aggregateType: 'conversation',
        aggregateId: conversationId,
      },
    );
    this.logger.info(
      { recordKind: payload.recordKind, recordId: payload.recordId, conversationId },
      'chat: сообщение шага записано',
    );
  }

  /** Итог «записи события» (#463): шаг с `attach: 'event_result'` несёт
   *  задачу, созданную из записи, — блок получает снимок её итога. Задачи
   *  уже нет (удалена) или события нет — блок без цитаты. Потолки — контракта
   *  блока: название 200, стадия 40. */
  private async eventResultOf(
    payload: WorkflowStepMessagePayload,
    tx: TransactionClient,
    targetProjectId: string | null,
  ): Promise<StepMessageBlock['eventResult']> {
    if (payload.eventRecord?.kind !== 'task') return undefined;
    // SEC-11: при публикации в канал проекта прикрепляем итог только неконфиденциальной
    // открытой задачи, принадлежащей ИМЕННО этому целевому проекту (защита от утечки из секретного проекта).
    if (payload.recordKind === 'project' || payload.to === 'project_channel') {
      const publicProjectId = this.tasks.publicProjectIdOf
        ? await this.tasks.publicProjectIdOf(payload.eventRecord.id)
        : null;
      if (!publicProjectId || !targetProjectId || publicProjectId !== targetProjectId) {
        return undefined;
      }
    }
    const snapshot = await this.origins.resultSnapshot(payload.eventRecord.id, tx);
    if (!snapshot) return undefined;
    return {
      taskId: snapshot.taskId,
      number: snapshot.number,
      title: snapshot.title.slice(0, 200),
      stageName: snapshot.stageName.slice(0, 40),
      outcome: snapshot.outcome,
      text: snapshot.text,
    };
  }
}
