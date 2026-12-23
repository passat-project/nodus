import { Inject, Injectable, Optional } from '@nestjs/common';
import { TASK_EVENTS, type PressConfig, type PressEntryResult } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import type {
  PressHostEvents,
  PressRecord,
  PressRoundRef,
} from '../../../core/ports/workflow-press-host.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { audienceIds } from '../access/task-access.js';
import { TaskHoldersService } from '../holders/task-holders.service.js';
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import { TasksRepository } from '../tasks/tasks.repository.js';

/**
 * События сбора отметок категории `task` (#434, #463): прогресс карточки,
 * блоки чата и адресные уведомления. Вынесено из хоста (I5): хост держит
 * блокировки, права и источники, а адресация/анти-спам живут здесь.
 *
 * «Все сотрудники» — broadcast-раунд: блоки чата не пишутся и персональные
 * уведомления о старте не рассылаются (запрос виден в «Моих задачах»);
 * возврат остаётся адресным — уведомление получает только возвращённый.
 */
@Injectable()
export class TaskPressEvents implements PressHostEvents {
  constructor(
    private readonly tasks: TasksRepository,
    private readonly eventBus: EventBus,
    @Optional() private readonly holders?: TaskHoldersService,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  /** Прогресс в карточке перечитать (payload task.updated): обычные роли
   *  задачи + участники адресного раунда (могут быть вне ролей). */
  async updated(
    tx: TransactionClient,
    record: PressRecord,
    actorId: string,
    round: PressRoundRef,
    config: Pick<PressConfig, 'sources'>,
  ): Promise<void> {
    const task = await this.tasks.findWithParticipants(record.id, tx);
    const broadcast = config.sources.some((source) => source.kind === 'all_employees');
    const rawAudience = [
      ...new Set([
        ...audienceIds(task),
        ...(broadcast ? [] : round.entries.map((entry) => entry.userId)),
      ]),
    ];
    const audience = await filterActiveTaskAudience(this.projects, task, rawAudience, tx);
    await this.eventBus.emit(
      tx,
      TASK_EVENTS.UPDATED,
      {
        taskId: task.id,
        number: task.number,
        audience,
        fields: ['press'],
      },
      { actorId, aggregateType: 'task', aggregateId: task.id },
    );
    // #438: синхронный пересчёт держателей после сдачи/отзыва/возврата/исключения
    // отметки в сборе (до ответа клиенту, без ожидания тика outbox).
    if (this.holders) await this.holders.recompute(tx, task.id);
  }

  /** Сдача отметки в чат малых раундов: «Иванов сдал результат». */
  async submitted(
    tx: TransactionClient,
    record: PressRecord,
    actorId: string,
    transitionName: string,
    result: PressEntryResult,
    pressed: number,
    total: number,
  ): Promise<void> {
    const task = await this.tasks.findWithParticipants(record.id, tx);
    const audience = await filterActiveTaskAudience(this.projects, task, audienceIds(task), tx);
    await this.eventBus.emit(
      tx,
      TASK_EVENTS.PRESS_SUBMITTED,
      {
        taskId: task.id,
        number: task.number,
        title: task.title,
        audience,
        transitionName,
        broadcast: false,
        result: {
          text: result.text.slice(0, 500),
          fileCount: result.fileCount,
          minutes: result.minutes,
        },
        pressed,
        total,
      },
      { actorId, aggregateType: 'task', aggregateId: task.id },
    );
  }

  /** Возврат на доработку: личное уведомление каждому (даже в broadcast —
   *  действие адресное), блок чата слушатель пишет только для малых раундов. */
  async returned(
    tx: TransactionClient,
    record: PressRecord,
    actorId: string,
    round: PressRoundRef & { transitionName: string },
    userIds: string[],
    reason: string,
    broadcast: boolean,
  ): Promise<void> {
    const task = await this.tasks.findWithParticipants(record.id, tx);
    const rawAudience = [
      ...new Set([
        ...audienceIds(task),
        ...(broadcast ? userIds : round.entries.map((entry) => entry.userId)),
      ]),
    ];
    const audience = await filterActiveTaskAudience(this.projects, task, rawAudience, tx);
    await this.eventBus.emit(
      tx,
      TASK_EVENTS.PRESS_RETURNED,
      {
        taskId: task.id,
        number: task.number,
        title: task.title,
        audience,
        transitionName: round.transitionName,
        broadcast,
        userIds,
        reason,
      },
      { actorId, aggregateType: 'task', aggregateId: task.id },
    );
  }

  /** Кворум собран, но проверки кнопки не прошли (#434, В1): отметка
   *  последнего сохранена, ответственному — причины и просьба нажать самому.
   *  Повторного сбора нет: раунд уже закрыт. */
  async completionBlocked(
    tx: TransactionClient,
    record: PressRecord,
    actorId: string | null,
    round: { transitionName: string },
    reasons: string[],
  ): Promise<void> {
    const task = await this.tasks.findWithParticipants(record.id, tx);
    const audience = await filterActiveTaskAudience(this.projects, task, [task.assigneeId], tx);
    await this.eventBus.emit(
      tx,
      TASK_EVENTS.PRESS_BLOCKED,
      {
        taskId: task.id,
        number: task.number,
        title: task.title,
        audience,
        transitionName: round.transitionName,
        reasons: reasons.slice(0, 20),
      },
      { actorId, aggregateType: 'task', aggregateId: task.id },
    );
    // #438: синхронный пересчёт держателей после сдачи/отзыва/возврата/исключения
    // отметки в сборе (до ответа клиенту, без ожидания тика outbox).
    if (this.holders) await this.holders.recompute(tx, task.id);
  }

  /** Старт адресного раунда: участникам «Нужно сдать результат». Для источника
   *  «Все сотрудники» событие не эмитится (анти-спам #434) — решает движок. */
  async started(
    tx: TransactionClient,
    record: PressRecord,
    payload: {
      transitionName: string;
      participantIds: string[];
      broadcast: boolean;
      actorId: string | null;
    },
  ): Promise<void> {
    const task = await this.tasks.findWithParticipants(record.id, tx);
    const rawAudience = [...new Set([...audienceIds(task), ...payload.participantIds])];
    const audience = await filterActiveTaskAudience(this.projects, task, rawAudience, tx);
    await this.eventBus.emit(
      tx,
      TASK_EVENTS.PRESS_REQUESTED,
      {
        taskId: task.id,
        number: task.number,
        title: task.title,
        audience,
        transitionName: payload.transitionName,
        broadcast: payload.broadcast,
        participantIds: payload.participantIds,
      },
      { actorId: payload.actorId, aggregateType: 'task', aggregateId: task.id },
    );
  }
}
