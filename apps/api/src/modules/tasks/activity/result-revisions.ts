import { Inject, Injectable, Optional } from '@nestjs/common';
import { stripRichTextToPlain, TASK_EVENTS, type SystemFileRef } from '@nodus/contracts';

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
 * Создание ревизии итога задачи (#380, #1848): единая точка для панели
 * «Добавить результат», отметки сообщения в чате и окна перехода — запись
 * ревизии + `task.result_set` в транзакции вызывающего. Выбранные файлы (#965)
 * считаются по списку вложений сообщений + прямым `fileIds` (#1848).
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
    data: { text: string; messageIds: string[]; attachmentIds: string[]; fileIds?: string[] },
    snaps: readonly ChatMessageSnapshot[],
    opts?: {
      fromTransition?: boolean;
      filesMeta?: SystemFileRef[];
      /** Эффективное целевое состояние стадии (если переход закрывает задачу, #2038). */
      effectiveSystemState?: string;
    },
  ): Promise<{ result: Awaited<ReturnType<ResultsRepository['create']>>; fileCount: number }> {
    const fileIds = data.fileIds ?? [];
    const result = await this.repo.create(tx, {
      taskId: task.id,
      text: data.text,
      messageIds: data.messageIds,
      attachmentIds: data.attachmentIds,
      fileIds,
      authorId: actorId,
    });
    const rawExcerptSource = data.text.trim() || snaps[0]?.excerpt || '';
    const cleanedExcerpt = stripRichTextToPlain(rawExcerptSource).trim();
    const excerpt = cleanedExcerpt.length > 0 ? cleanedExcerpt.slice(0, 240) : undefined;
    const sourceMessageId = data.messageIds[0];
    // Для закрытой (или закрываемой переходом) задачи закрытого проекта отсекаем внешних участников из WS-аудитории (#1794, #2038).
    const audience = await filterActiveTaskAudience(
      this.projects,
      {
        projectId: task.projectId ?? null,
        systemState: opts?.effectiveSystemState ?? task.systemState ?? '',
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
        ...(sourceMessageId ? { sourceMessageId } : {}),
        ...(opts?.filesMeta && opts.filesMeta.length > 0 ? { files: opts.filesMeta } : {}),
      },
      { actorId, aggregateType: 'task', aggregateId: task.id },
    );
    // Файлы итога (#965, #1848): выбранные вложения сообщений + прямые файлы результата.
    const selected = new Set(data.attachmentIds);
    const chatFileCount = snaps.reduce((sum, snap) => {
      const chosen = snap.attachmentIds.filter((id) => selected.has(id)).length;
      return sum + (chosen > 0 ? chosen : snap.attachmentCount);
    }, 0);
    return { result, fileCount: chatFileCount + fileIds.length };
  }
}
