import { Inject, Injectable, Optional } from '@nestjs/common';
import { CORRESPONDENCE_EVENTS, TASK_EVENTS, type DomainEvent } from '@nodus/contracts';
import { z } from 'zod';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  TASK_ORIGIN_READER,
  type TaskOriginReader,
} from '../../tasks/ports/task-origin-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { LettersRepository } from '../letters/letters.repository.js';
import { LetterAudienceService } from './letter-audience.service.js';

const taskEventSchema = z.object({
  taskId: z.uuid(),
  fields: z.array(z.string()).optional(),
  parentId: z.uuid().nullable().optional(),
  previousParentId: z.uuid().nullable().optional(),
});

/**
 * Проекция колонок «Поручения» и «Часы» письма (#465, #1454) + возврат письма на
 * рассмотрение при удалении единственного поручения (S4A-17, решение A2):
 * при создании, смене стадии/группы, перепривязке подзадачи, удалении поручения
 * или списании времени (включая подзадачи поручения) пересчитывает
 * `assignments_total`, `assignments_closed` и `assignments_spent_minutes` на
 * строке письма через read-порт `TASK_ORIGIN_READER` и шлёт WS-сигнал
 * `correspondence.letter_assignments_updated` (I3: модуль писем не трогает таблицы задач).
 */
@Injectable()
export class LetterAssignmentStatsHandler {
  static readonly eventTypes = [
    TASK_EVENTS.CREATED,
    TASK_EVENTS.UPDATED,
    TASK_EVENTS.STAGE_CHANGED,
    TASK_EVENTS.STATUS_CHANGED,
    TASK_EVENTS.DELETED,
    TASK_EVENTS.TIME_LOGGED,
    TASK_EVENTS.TIME_UPDATED,
    TASK_EVENTS.TIMER_STOPPED,
  ] as const;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly letters: LettersRepository,
    @Inject(TASK_ORIGIN_READER) private readonly origins: TaskOriginReader,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
    @Optional() @Inject(WORKFLOW_PRESS) private readonly press?: WorkflowPress,
    @Optional() private readonly eventBus?: EventBus,
    @Optional() private readonly audience?: LetterAudienceService,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!this.origins.rootLetterOriginOf || !this.origins.statsForSource) return;
    const parsed = taskEventSchema.safeParse(event.payload);
    if (!parsed.success) return;
    // Для `task.updated` пересчитываем статистику только при смене родителя (перенос подзадачи, #1454).
    if (event.type === TASK_EVENTS.UPDATED) {
      const parentTouched =
        parsed.data.fields?.includes('parentId') === true ||
        parsed.data.parentId !== undefined ||
        parsed.data.previousParentId !== undefined;
      if (!parentTouched) return;
    }
    const probeIds = [
      parsed.data.taskId,
      ...(parsed.data.previousParentId ? [parsed.data.previousParentId] : []),
    ];
    const letterIds = new Set<string>();
    for (const id of probeIds) {
      const found = await this.origins.rootLetterOriginOf(id);
      if (found) letterIds.add(found);
    }
    if (letterIds.size === 0) return;

    for (const letterId of letterIds) {
      await this.recomputeForLetter(event, parsed.data.taskId, letterId);
    }
  }

  /** Пересчёт агрегатов поручений одного письма и публикация WS-обновления (#465, #1454). */
  private async recomputeForLetter(
    event: DomainEvent<Record<string, unknown>>,
    taskId: string,
    letterId: string,
  ): Promise<void> {
    await this.txRunner.run(async (tx) => {
      await this.letters.lock(tx, letterId);
      const letter = await this.letters.findDetailById(letterId, tx);
      if (!letter || letter.deletedAt !== null) return;
      const stats = await this.origins.statsForSource!({ kind: 'letter', id: letterId }, tx);

      // S4A-17 (решение A2): если удалено единственное прямое поручение у входящего
      // письма «В работе» (total === 0), возвращаем письмо на стадию «На резолюции»
      // (`on_resolution`), чтобы адресат мог расписать его заново.
      let returnStage: { id: string; systemState: string; outcome: string | null } | null = null;
      if (
        event.type === TASK_EVENTS.DELETED &&
        stats.total === 0 &&
        letter.direction === 'incoming' &&
        letter.registeredAt !== null &&
        letter.systemState === 'active' &&
        letter.resolvedAt !== null &&
        this.catalog
      ) {
        const directOrigin = await this.origins.originOf(taskId, tx);
        if (directOrigin?.kind === 'letter' && directOrigin.id === letterId) {
          const stages = await this.catalog.liveStages(letter.workflowId);
          const onResolution = stages.find((s) => s.code === 'on_resolution');
          if (onResolution && onResolution.id !== letter.stageId) {
            returnStage = {
              id: onResolution.id,
              systemState: onResolution.systemState,
              outcome: onResolution.outcome ?? null,
            };
          }
        }
      }

      const statsChanged =
        letter.assignmentsTotal !== stats.total ||
        letter.assignmentsClosed !== stats.closed ||
        letter.assignmentsSpentMinutes !== stats.spentMinutes;
      if (!statsChanged && !returnStage) return;

      await this.letters.update(tx, letterId, {
        assignmentsTotal: stats.total,
        assignmentsClosed: stats.closed,
        assignmentsSpentMinutes: stats.spentMinutes,
        ...(returnStage
          ? {
              stageId: returnStage.id,
              systemState: returnStage.systemState,
              stageOutcome: returnStage.outcome,
            }
          : {}),
      });

      if (returnStage) {
        await this.press?.cancelForRecord(tx, 'letter', letterId);
        if (this.eventBus) {
          const routing = this.audience
            ? await this.audience.routingFor(
                { ...letter, systemState: returnStage.systemState },
                tx,
              )
            : {};
          await this.eventBus.emit(
            tx,
            CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED,
            {
              letterId,
              fromStageId: letter.stageId,
              toStageId: returnStage.id,
              toStageCode: 'on_resolution',
              fromState: letter.systemState,
              toState: returnStage.systemState,
              transitionName: 'Возврат на рассмотрение',
              ...routing,
            },
            {
              actorId: event.actorId ?? undefined,
              aggregateType: 'letter',
              aggregateId: letterId,
            },
          );
        }
        return;
      }

      // Сообщаем клиентам письма об обновлении счётчиков/часов поручений без F5 (#1454).
      if (statsChanged && this.eventBus) {
        const routing = this.audience ? await this.audience.routingFor(letter, tx) : {};
        await this.eventBus.emit(
          tx,
          CORRESPONDENCE_EVENTS.LETTER_ASSIGNMENTS_UPDATED,
          { letterId, ...routing },
          {
            actorId: event.actorId ?? undefined,
            aggregateType: 'letter',
            aggregateId: letterId,
          },
        );
      }
    });
  }
}
