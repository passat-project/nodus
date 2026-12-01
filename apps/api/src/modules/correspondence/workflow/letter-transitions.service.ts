import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  ErrorCode,
  type AuthUser,
  type ExecuteActionBody,
  type ExecuteLetterTransitionResult,
  type ExecuteTransitionBody,
  type WorkflowAction,
  type WorkflowTransition,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  WORKFLOW_ENGINE,
  type WorkflowEnginePort,
} from '../../workflows/ports/workflow-engine.port.js';
import {
  WORKFLOW_STEP_INPUTS,
  type WorkflowStepInputsReader,
} from '../../workflows/ports/workflow-step-inputs.port.js';
import { LettersQueryService } from '../letters/letters-query.service.js';
import { LetterOutgoingMailService } from '../mail/letter-outgoing-mail.service.js';

/**
 * Переходы письма (#55, Р1/Р3; #464 — отправка по почте): кнопки движка и
 * исполнение в транзакции. После коммита перехода с секцией `deliveryMail`
 * задание ставится в очередь BullMQ `correspondence-mail-outbox`.
 */
@Injectable()
export class LetterTransitionsService {
  constructor(
    private readonly query: LettersQueryService,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(WORKFLOW_ENGINE) private readonly engine: WorkflowEnginePort,
    @Inject(WORKFLOW_STEP_INPUTS) private readonly stepInputs: WorkflowStepInputsReader,
    @Optional() private readonly outgoingMail?: LetterOutgoingMailService,
  ) {}

  async available(user: AuthUser, letterId: string): Promise<WorkflowTransition[]> {
    await this.query.visibleRow(user, letterId);
    return this.txRunner.run(async (tx) => {
      const actor = { id: user.id, permissions: user.permissions };
      const transitions = await this.engine.available(tx, letterId, 'letter', actor);
      const decorated = await this.stepInputs.decorate(
        tx,
        { kind: 'letter', id: letterId },
        actor,
        { transitions, actions: [] },
      );
      return decorated.transitions;
    });
  }

  /** Действия без смены статуса (#633, аудит В1): та же панель, что у задачи —
   *  иначе опубликованное действие письма негде нажать. */
  async availableActions(user: AuthUser, letterId: string): Promise<WorkflowAction[]> {
    await this.query.visibleRow(user, letterId);
    return this.txRunner.run(async (tx) => {
      const actor = { id: user.id, permissions: user.permissions };
      const actions = await this.engine.availableActions(tx, letterId, 'letter', actor);
      const decorated = await this.stepInputs.decorate(
        tx,
        { kind: 'letter', id: letterId },
        actor,
        { transitions: [], actions },
      );
      return decorated.actions;
    });
  }

  /** Нажатие действия письма: окно, журнал `record_kind='action'`, статус тот же.
   *  Событие уходит в event log — история письма и чат-блок читают его. */
  async pressAction(
    user: AuthUser,
    letterId: string,
    actionId: string,
    body: ExecuteActionBody,
  ): Promise<ExecuteLetterTransitionResult> {
    const row = await this.query.visibleRow(user, letterId);
    await this.txRunner.run(async (tx) => {
      const pressed = await this.engine.pressAction(
        tx,
        letterId,
        'letter',
        { id: user.id, permissions: user.permissions },
        actionId,
        {
          form: body.form,
          ...(body.override !== undefined ? { override: body.override } : {}),
          ...(body.reason !== undefined ? { reason: body.reason } : {}),
        },
      );
      await this.eventBus.emit(
        tx,
        CORRESPONDENCE_EVENTS.LETTER_ACTION_PRESSED,
        {
          letterId,
          regNumber: row.regNumber,
          actionId,
          actionName: pressed.actionName,
          stageName: pressed.stageName,
          recordId: pressed.recordId,
          ...(pressed.commentLabel ? { commentLabel: pressed.commentLabel } : {}),
        },
        { actorId: user.id, aggregateType: 'letter', aggregateId: letterId },
      );
    });
    const [letter, transitions] = await Promise.all([
      this.query.detail(user, letterId),
      this.available(user, letterId),
    ]);
    return { letter, transitions };
  }

  async execute(
    user: AuthUser,
    letterId: string,
    transitionId: string,
    body: ExecuteTransitionBody,
  ): Promise<ExecuteLetterTransitionResult> {
    await this.query.visibleRow(user, letterId);
    try {
      await this.txRunner.run(async (tx) => {
        const execution = await this.engine.execute(
          tx,
          letterId,
          'letter',
          { id: user.id, permissions: user.permissions },
          { transitionId },
          {
            form: body.form,
            override: body.override,
            reason: body.reason,
            confirmEmptyNumberParts: body.confirmEmptyNumberParts,
          },
        );
        // Событие закрытия без регистрации дублируется сервисом (адаптер уже
        // его шлёт) — здесь только аудит-след причины в журнале переходов.
        void execution;
      });
    } catch (error) {
      throw await this.explain(user, letterId, body, error);
    }
    // После коммита перехода «Отправить по почте» ставим задание в BullMQ (#464).
    if (body.form?.deliveryMail && this.outgoingMail) {
      await this.outgoingMail.enqueueForLetter(letterId, user.id, body.form.deliveryMail);
    }
    const [letter, transitions] = await Promise.all([
      this.query.detail(user, letterId),
      this.available(user, letterId),
    ]);
    return { letter, transitions };
  }

  /** Понятная ошибка вместо «переход не разрешён» для повторной регистрации. */
  private async explain(
    user: AuthUser,
    letterId: string,
    body: ExecuteTransitionBody,
    error: unknown,
  ): Promise<unknown> {
    if (!(error instanceof DomainException)) return error;
    if (error.code !== ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED) return error;
    if (!body.form?.registration) return error;
    const row = await this.query.visibleRow(user, letterId);
    if (!row.registeredAt || !row.regNumber) return error;
    return new DomainException(
      ErrorCode.LETTER_ALREADY_REGISTERED,
      'Letter is already registered',
      { regNumber: row.regNumber },
    );
  }

  /** Событие смены стадии доступно и без переходов (мост чата, #463). */
  static readonly stageChangedEvent = CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED;
}
