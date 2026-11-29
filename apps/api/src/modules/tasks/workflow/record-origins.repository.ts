import { Injectable } from '@nestjs/common';
import { statesOfPhase, type RecordOrigin } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { StepOpenOrigin } from '../../../core/ports/workflow-step-target.port.js';

/** Строка происхождения созданной задачи: шаг + нажавший. */
export interface RecordOriginWrite extends RecordOrigin {
  taskId: string;
  /** Нажавший (у правила — владелец правила); null только у системных путей. */
  actorId: string | null;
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
 */
@Injectable()
export class RecordOriginsRepository {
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
}
