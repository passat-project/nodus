import { Injectable } from '@nestjs/common';
import { statesOfPhase, type RecordOrigin } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { StepOpenOrigin } from '../../../core/ports/workflow-step-target.port.js';

/** Строка происхождения созданной задачи: шаг + нажавший. */
export interface RecordOriginWrite extends RecordOrigin {
  taskId: string;
  /** Нажавший (у правила — владелец правила); null только у системных путей. */
  actorId: string | null;
}

/** Задача, созданная из записи (порт `TASK_ORIGIN_READER`, #463): поля
 *  строки без гидратации каталога и поддерева — их добавляет провайдер. */
export interface OriginTaskRow {
  id: string;
  number: number;
  title: string;
  typeId: string;
  stageId: string;
  systemState: string;
  assigneeId: string;
  deadline: Date | null;
  spentMinutes: number;
  createdAt: Date;
  /** Ревизий итога в `task_results` (текущий итог — последняя). */
  resultCount: number;
}

/**
 * `record_origins` (#436): происхождение задачи, созданной шагом «Создать
 * задачи по шаблону». Одна строка на задачу (PK task_id): задача помнит
 * ровно одну кнопку/правило, которой создана. Читается окном кнопки
 * («уже выдано») и защитой от повтора.
 *
 * Отдельно от `tasks.source/source_id`: там дедуп «В задачу» из чата
 * (частичный unique `tasks_source_dedup_key`), а шаг законно создаёт
 * несколько задач из одной записи — по одной на отмеченное значение.
 *
 * Читающая сторона связи (#463): «задачи, созданные из записи» — блок
 * «Поручения» карточки письма (`TASK_ORIGIN_READER`). Видимость смотрящего
 * накладывает провайдер порта, не эти методы.
 */
@Injectable()
export class RecordOriginsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Происхождение — в транзакции создания задачи. */
  async insert(tx: TransactionClient, origin: RecordOriginWrite): Promise<void> {
    await tx.recordOrigin.create({
      data: {
        taskId: origin.taskId,
        sourceKind: origin.sourceKind,
        sourceId: origin.sourceId,
        ownerKind: origin.ownerKind,
        ownerId: origin.ownerId,
        ownerName: origin.ownerName,
        stepId: origin.stepId,
        valueKey: origin.valueKey,
        actorId: origin.actorId,
      },
    });
  }

  /** Незакрытые задачи, созданные шагом `stepId` из записи: удалённые и
   *  дошедшие до итога (фаза `final` — «закрыта») не считаются. Порядок
   *  создания — порядок выдачи значений в окне. */
  async open(
    tx: TransactionClient,
    source: { kind: string; id: string },
    stepId: string,
  ): Promise<StepOpenOrigin[]> {
    const rows = await tx.recordOrigin.findMany({
      where: {
        sourceKind: source.kind,
        sourceId: source.id,
        stepId,
        task: { deletedAt: null, systemState: { notIn: statesOfPhase('final') } },
      },
      select: { valueKey: true, task: { select: { id: true, title: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => ({
      taskId: row.task.id,
      name: row.task.title,
      valueKey: row.valueKey,
    }));
  }

  /** Живые задачи, созданные из записи (#463): порядок создания, потолок —
   *  у вызывающего. Видимость смотрящего накладывает провайдер порта
   *  (`TASK_ORIGIN_READER`) — репозиторий её не сочиняет. */
  async createdTasks(
    source: { kind: string; id: string },
    limit: number,
    tx?: TransactionClient,
  ): Promise<OriginTaskRow[]> {
    const rows = await (tx ?? this.prisma).task.findMany({
      where: this.createdWhere(source),
      select: {
        id: true,
        number: true,
        title: true,
        typeId: true,
        stageId: true,
        systemState: true,
        assigneeId: true,
        deadline: true,
        spentMinutes: true,
        createdAt: true,
        _count: { select: { results: { where: { deletedAt: null } } } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    return rows.map(({ _count, ...row }) => ({ ...row, resultCount: _count.results }));
  }

  /** Сколько живых задач создано из записи — без видимости (#463):
   *  серверные правила («проект письма только чтение») видят весь круг. */
  countCreated(source: { kind: string; id: string }, tx?: TransactionClient): Promise<number> {
    return (tx ?? this.prisma).task.count({ where: this.createdWhere(source) });
  }

  /** Люди живых созданных задач — без дублей (#463): постановщик,
   *  ответственный, соисполнители и наблюдатели. */
  async participantsOfCreated(
    source: { kind: string; id: string },
    tx?: TransactionClient,
  ): Promise<string[]> {
    const rows = await (tx ?? this.prisma).task.findMany({
      where: this.createdWhere(source),
      select: {
        creatorId: true,
        assigneeId: true,
        participants: { select: { userId: true } },
      },
    });
    const ids = new Set<string>();
    for (const row of rows) {
      ids.add(row.creatorId);
      ids.add(row.assigneeId);
      for (const participant of row.participants) ids.add(participant.userId);
    }
    return [...ids];
  }

  /** Запись-источник задачи по `record_origins` (#463) или null. */
  originOf(taskId: string, tx?: TransactionClient) {
    return (tx ?? this.prisma).recordOrigin.findUnique({
      where: { taskId },
      select: { sourceKind: true, sourceId: true },
    });
  }

  /** Живые задачи, созданные из записи: мягко удалённые не входят никуда. */
  private createdWhere(source: { kind: string; id: string }) {
    return {
      deletedAt: null,
      recordOrigin: { is: { sourceKind: source.kind, sourceId: source.id } },
    };
  }
}
