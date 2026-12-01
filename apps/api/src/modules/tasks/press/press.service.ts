import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  pressConfigSchema,
  pressEntryResultOf,
  pressEntryResultSchema,
  transitionFormSchema,
  ui,
  type AuthUser,
  type PressRoundView,
  type TransitionFormInput,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { actorRoles, taskAccess } from '../access/task-access.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { TimeService } from '../time/time.service.js';
import { CHAT_MESSAGE_ACCESS, type ChatMessageAccess } from '../../chat/message-access.port.js';
import { PressEvents } from './press-events.service.js';
import {
  WORKFLOW_ENGINE,
  type WorkflowEnginePort,
} from '../../workflows/ports/workflow-engine.port.js';
import {
  WORKFLOW_PRESS_READER,
  type WorkflowPressReader,
} from '../../workflows/ports/workflow-press-reader.port.js';
import {
  WORKFLOW_RECORD_WRITER,
  type WorkflowRecordWriter,
} from '../../workflows/ports/workflow-record-writer.port.js';
import { PressRepository } from './press.repository.js';
import { PressRoundsService } from './press-rounds.service.js';

type PressTask = Awaited<ReturnType<TasksRepository['findWithParticipants']>>;

/**
 * Сдача/отзыв отметки сбора (#434). Одна транзакция и FOR UPDATE строки
 * задачи: два «последних» нажатия сериализуются, кворум срабатывает ровно
 * один раз. Участник заполняет личные разделы окна кнопки (время, итог,
 * комментарий); время пишется сразу его записью, итог — в press_entries.
 * При кворуме движок выполняет обычный переход с `pressCompletion`, а ввод
 * закрывающего становится итогом задачи и блоком перехода в чате.
 */
@Injectable()
export class PressService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly repo: PressRepository,
    private readonly rounds: PressRoundsService,
    private readonly tasks: TasksRepository,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    private readonly time: TimeService,
    @Inject(CHAT_MESSAGE_ACCESS) private readonly messages: ChatMessageAccess,
    @Inject(WORKFLOW_RECORD_WRITER) private readonly records: WorkflowRecordWriter,
    private readonly pressEvents: PressEvents,
    @Inject(WORKFLOW_ENGINE) private readonly engine: WorkflowEnginePort,
    @Inject(WORKFLOW_PRESS_READER) private readonly pressReader: WorkflowPressReader,
  ) {}

  submit(
    user: AuthUser,
    taskId: string,
    input: TransitionFormInput,
  ): Promise<PressRoundView | null> {
    return this.txRunner.run(async (tx) => this.submitInTx(tx, user, taskId, input));
  }

  withdraw(user: AuthUser, taskId: string): Promise<PressRoundView | null> {
    return this.txRunner.run(async (tx) => this.withdrawInTx(tx, user, taskId));
  }

  /** Последний раунд (открытый или завершённый) без проверки видимости задачи:
   *  ответ нажавшему после кворума, когда задача ему уже не видна (#434). */
  latestView(viewerId: string, taskId: string): Promise<PressRoundView | null> {
    return this.txRunner.run((tx) => this.rounds.viewLatestForTask(taskId, viewerId, false, tx));
  }

  private canManage(task: PressTask, user: AuthUser): boolean {
    return taskAccess(actorRoles(task, user.id), user.permissions).canEdit;
  }

  private async submitInTx(
    tx: TransactionClient,
    user: AuthUser,
    taskId: string,
    input: TransitionFormInput,
  ): Promise<PressRoundView | null> {
    // Единый порядок блокировок (#434, В6): проект → задача. Иначе правка
    // задачи (проект → задача) и сдача отметки (задача) дают deadlock 40P01.
    const preliminary = await this.tasks.findWithParticipants(taskId, tx);
    if (preliminary.projectId) await this.projects.lockProject(tx, preliminary.projectId);
    await this.tasks.lock(tx, taskId);
    const task = await this.tasks.findWithParticipants(taskId, tx);
    const canManage = this.canManage(task, user);
    const round = await this.repo.findOpenRound(tx, 'task', taskId);
    if (!round || round.stageId !== task.stageId) {
      throw DomainException.notFound('Press round not found');
    }
    const entry = round.entries.find((item) => item.userId === user.id);
    if (!entry) throw DomainException.forbidden('Press is not allowed');
    if (entry.state === 'pressed') {
      // Идемпотентность повторного клика с новым ключом запроса.
      return this.rounds.viewForTask(taskId, round.stageId, user.id, canManage, tx);
    }
    const config = pressConfigSchema.parse(round.config);
    if (entry.state !== 'waiting' && entry.state !== 'returned') {
      throw DomainException.forbidden('Press is not allowed');
    }
    if (config.order === 'sequential') {
      const first = round.entries
        .filter((item) => item.state === 'waiting' || item.state === 'returned')
        .sort((a, b) => a.order - b.order)[0];
      if (first?.userId !== user.id) throw DomainException.forbidden('Press is not your turn');
    }
    const form = transitionFormSchema.parse(round.form);
    const check = this.pressReader.checkPressInput(form, input);
    if (check.missing.length > 0 || check.unexpected.length > 0) {
      throw new DomainException(
        ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID,
        'Press form input is invalid',
        { transitionId: round.transitionId, ...check },
      );
    }

    const timeEntry =
      input.time && form.sections.some((section) => section.kind === 'time')
        ? await this.time.addManualInTx(
            tx,
            user.id,
            { id: task.id, projectId: task.projectId },
            input.time,
          )
        : null;
    let result = pressEntryResultOf(input);
    // Результат мог быть сохранён в карточке задачи до нажатия кнопки:
    // пустое окно не должно затирать уже показанный результат (#965).
    if (!result.text && result.messageIds.length === 0 && entry.result) {
      result = pressEntryResultSchema.parse(entry.result);
    }
    if (result.messageIds.length > 0 || result.attachmentIds.length > 0) {
      // Чужие/удалённые/чужая беседа — одинаковый 404 (без оракула), как в
      // каноническом окне перехода: id из тела не доверяем (#434, security).
      const snaps = await this.messages.taskMessages(taskId, result.messageIds, user.id, tx);
      if (snaps.length !== result.messageIds.length) {
        throw DomainException.notFound('Message not found');
      }
      // Файл итога — вложение выбранного сообщения (#965).
      const allowed = new Set(snaps.flatMap((snap) => snap.attachmentIds));
      if (result.attachmentIds.some((id) => !allowed.has(id))) {
        throw DomainException.notFound('Attachment not found');
      }
      // Выбор по файлам — внутри сообщения; сообщение без явного выбора
      // отдаёт все свои вложения (старые ревизии, перенос целиком).
      const selected = new Set(result.attachmentIds);
      result.fileCount = snaps.reduce((sum, snap) => {
        const chosen = snap.attachmentIds.filter((id) => selected.has(id)).length;
        return sum + (chosen > 0 ? chosen : snap.attachmentCount);
      }, 0);
    }
    await this.repo.updateEntry(tx, entry.id, {
      state: 'pressed',
      pressedAt: new Date(),
      input,
      result,
      timeEntryId: timeEntry?.id ?? null,
      returnReason: null,
    });
    await this.records.write(tx, {
      entityKind: 'task',
      entityId: taskId,
      transitionId: round.transitionId,
      stageId: round.stageId,
      actorId: user.id,
      recordKind: 'press',
      participantId: user.id,
      comment: result.text || input.comment || null,
      fields: this.recordFields(input),
      timeEntryId: timeEntry?.id ?? null,
    });
    const pressed = round.entries.filter(
      (item) => item.state === 'pressed' || item.userId === user.id,
    ).length;
    const total = round.entries.filter((item) => item.state !== 'excluded').length;
    const broadcast = this.pressEvents.isBroadcast(config);
    await this.pressEvents.updated(tx, task, user.id, round, config);
    if (!broadcast) {
      await this.pressEvents.submitted(
        tx,
        task,
        user.id,
        round.transitionName,
        result,
        pressed,
        total,
      );
    }

    const required =
      config.quorum.kind === 'all'
        ? total
        : config.quorum.kind === 'any'
          ? 1
          : Math.min(config.quorum.count, total);
    if (pressed < required) {
      return this.rounds.viewForTask(taskId, round.stageId, user.id, canManage, tx);
    }

    // Кворум: раунд закрывается сразу. Если проверки кнопки не пройдут,
    // повторного сбора не будет — ответственный нажмёт обычной кнопкой
    // (решение владельца 16.11, В1).
    await this.repo.completeRound(tx, round.id, new Date());
    const closing: TransitionFormInput = {
      ...(input.result ? { result: input.result } : {}),
      ...(input.comment ? { comment: input.comment } : {}),
    };
    // Savepoint: сбой проверок откатывает только эффекты движка, но не
    // отметку последнего участника и не закрытие раунда.
    await tx.$executeRawUnsafe('SAVEPOINT press_completion');
    try {
      await this.engine.execute(
        tx,
        taskId,
        'task',
        user,
        { transitionId: round.transitionId },
        { pressCompletion: true, ...(Object.keys(closing).length > 0 ? { form: closing } : {}) },
      );
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT press_completion');
    } catch (error) {
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT press_completion');
      if (!(error instanceof DomainException)) throw error;
      await this.pressEvents.completionBlocked(tx, task, user.id, round, this.gateReasonsOf(error));
    }
    return null;
  }

  /** Проекция ввода для журнала — общая форма `{поле: {откуда, куда}}`.
   *  Полный ввод отметки лежит в `press_entries.input` (#434, В7). */
  private recordFields(input: TransitionFormInput): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(input)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => [key, { from: null, to: value }]),
    );
  }

  /** Причины отказа кнопки — человеческим текстом для уведомления. */
  private gateReasonsOf(error: unknown): string[] {
    if (!(error instanceof DomainException)) return [];
    const details = error.details?.reasons;
    if (!Array.isArray(details)) return [error.message];
    const labels = ui.tasks.gate as Record<string, string>;
    return details.map((reason) => {
      const kind =
        reason && typeof reason === 'object' && 'kind' in reason
          ? String((reason as { kind: unknown }).kind)
          : '';
      return labels[kind] ?? error.message;
    });
  }

  private async withdrawInTx(
    tx: TransactionClient,
    user: AuthUser,
    taskId: string,
  ): Promise<PressRoundView | null> {
    const preliminary = await this.tasks.findWithParticipants(taskId, tx);
    if (preliminary.projectId) await this.projects.lockProject(tx, preliminary.projectId);
    await this.tasks.lock(tx, taskId);
    const task = await this.tasks.findWithParticipants(taskId, tx);
    const canManage = this.canManage(task, user);
    const round = await this.repo.findOpenRound(tx, 'task', taskId);
    if (!round || round.stageId !== task.stageId) {
      throw DomainException.notFound('Press round not found');
    }
    const entry = round.entries.find((item) => item.userId === user.id);
    if (!entry) throw DomainException.forbidden('Press is not allowed');
    if (entry.state !== 'pressed') {
      return this.rounds.viewForTask(taskId, round.stageId, user.id, canManage, tx);
    }
    if (entry.timeEntryId) await this.time.removeInTx(tx, user.id, entry.timeEntryId);
    await this.repo.updateEntry(tx, entry.id, {
      state: 'waiting',
      pressedAt: null,
      input: null,
      result: null,
      timeEntryId: null,
    });
    await this.records.write(tx, {
      entityKind: 'task',
      entityId: taskId,
      transitionId: round.transitionId,
      stageId: round.stageId,
      actorId: user.id,
      recordKind: 'withdraw',
      participantId: user.id,
    });
    const config = pressConfigSchema.parse(round.config);
    await this.pressEvents.updated(tx, task, user.id, round, config);
    return this.rounds.viewForTask(taskId, round.stageId, user.id, canManage, tx);
  }
}
