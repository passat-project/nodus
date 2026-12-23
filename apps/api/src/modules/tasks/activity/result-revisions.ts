import { Inject, Injectable, Optional } from '@nestjs/common';
import { TASK_EVENTS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { audienceIds } from '../access/task-access.js';
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import type { ChatMessageSnapshot } from '../../chat/message-access.port.js';
import { ResultsRepository } from './results.repository.js';

/** Задача для записи итога: аудитория события и номер (роли не нужны). */
export interface ResultTask {
  id: string;
  number: number;
  projectId?: string | null;
  systemState?: string;
  creatorId: string;
  assigneeId: string;
  participants: readonly { userId: string; role: string }[];
}

/**
 * Создание ревизии итога задачи (#380): единая точка для «Добавить
 * результат» и окна перехода — запись ревизии + `task.result_set` в
 * транзакции вызывающего. Выбранные файлы (#965) считаются по списку
 * вложений; пусто — Σ attachmentCount снимков сообщений, поэтому
 * вызывающий обязан передать снимки всех messageIds (проверка
 * принадлежности беседе задачи — там же).
 */
@Injectable()
export class ResultRevisions {
  constructor(
    private readonly repo: ResultsRepository,
    private readonly eventBus: EventBus,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  async create(
    tx: TransactionClient,
    actorId: string,
    task: ResultTask,
    data: { text: string; messageIds: string[]; attachmentIds: string[] },
    snaps: readonly ChatMessageSnapshot[],
    opts?: { fromTransition?: boolean },
  ): Promise<{ result: Awaited<ReturnType<ResultsRepository['create']>>; fileCount: number }> {
    const result = await this.repo.create(tx, {
      taskId: task.id,
      text: data.text,
      messageIds: data.messageIds,
      attachmentIds: data.attachmentIds,
      authorId: actorId,
    });
    const trimmed = data.text.trim();
    const excerpt = trimmed.length > 0 ? trimmed.slice(0, 140) : undefined;
    // Для закрытой задачи закрытого проекта отсекаем внешних участников из WS-аудитории (#1794).
    const audience = await filterActiveTaskAudience(
      this.projects,
      {
        projectId: task.projectId ?? null,
        systemState: task.systemState ?? '',
        creatorId: task.creatorId,
        assigneeId: task.assigneeId,
        participants: task.participants,
      },
      audienceIds(task),
      tx,
    );
    await this.eventBus.emit(
      tx,
      TASK_EVENTS.RESULT_SET,
      {
        taskId: task.id,
        number: task.number,
        audience,
        resultId: result.id,
        ...(opts?.fromTransition ? { fromTransition: true } : {}),
        ...(excerpt ? { excerpt } : {}),
      },
      { actorId, aggregateType: 'task', aggregateId: task.id },
    );
    // Файлы итога (#965): выбранные вложения уточняют набор **внутри
    // сообщения**; если у сообщения ничего не выбрано — все его вложения
    // (старые ревизии и перенос сообщения целиком).
    const selected = new Set(data.attachmentIds);
    const fileCount = snaps.reduce((sum, snap) => {
      const chosen = snap.attachmentIds.filter((id) => selected.has(id)).length;
      return sum + (chosen > 0 ? chosen : snap.attachmentCount);
    }, 0);
    return { result, fileCount };
  }
}
