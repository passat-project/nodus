/* eslint-disable nodus-internal/max-lines-warn -- движок перехода и действия: порядок нажатия (окно → гейты → номера → статус → журнал → шаги #634) читается одним файлом */
import { awaitingOf } from './awaiting-roles.js';
import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  isFinalState,
  matchesDecider,
  type ProcessCategory,
  type TransitionFormInput,
  type WorkflowAction,
  type WorkflowTransition,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import { buildStageFlagIndex } from '../../../../core/lists/stage-flag-index.js';
import type {
  WorkflowActor,
  WorkflowActorSubject,
  WorkflowStageChangeMeta,
} from '../../../../core/ports/workflow-entity.port.js';
import type {
  TransitionChoice,
  TransitionExecution,
  WorkflowEnginePort,
} from '../../ports/workflow-engine.port.js';
import { NumberSeriesService } from '../../numbering/number-series.service.js';
import { NUMBER_ISSUE, type NumberIssue } from '../../../custom-fields/ports/number-issue.port.js';
import {
  effectiveTargetId,
  evaluateValidators,
  matchesChoice,
  outgoingTransitions,
  type TargetContext,
  type TransitionDef,
} from '../transition-rules.js';
import { ConditionEvaluator } from '../conditions/evaluator.service.js';
import { approverContext } from './approver-context.js';
import {
  computeAvailableActions,
  computeAvailableBundleBatch,
  computeAvailableTransitions,
  type AvailableBundle,
} from './available-bundle-batch.js';
import { assertGateOverride, engineGates } from './gate-runtime.js';
import { canShow, conditionsWithoutBypass, vacancyReasons } from './transition-availability.js';
import * as exec from './transition-execution-helpers.js';
import { WorkflowEntityRegistry } from './entity-adapter.registry.js';
import { StepRunner } from '../steps/step-runner.service.js';
import { runButtonSteps } from '../steps/run-button-steps.js';
import { TransitionRecordsRepository } from './transition-records.repository.js';
import { WorkflowRepository, type LoadedWorkflow, type StageRow } from '../workflow.repository.js';

/**
 * Движок маршрутов «Процессов» (ADR-0020/ADR-0024): доступные переходы
 * (кнопки с причинами блокировки, показом и итогом цели) и выполнение
 * перехода в транзакции вызывающего — блокировка сущности, условия, окно
 * перехода (#380), гейты (обход — флаг адаптера + причина), смена стадии
 * адаптером, запись общего журнала `transition_records`. Движок не знает ни
 * таблиц сущностей, ни их прав и ролей: всё это отдаёт адаптер (порт
 * `WorkflowEntityAdapter`). Журнал пишет движок — таблица модуля «Процессы».
 */
/** Субъект адаптера + права актора: движок заполняет `permissions` сам —
 *  условия `permission` проверяются одинаково в `available` и `execute`. */
type EngineSubject = WorkflowActorSubject & { permissions: readonly string[] };
@Injectable()
export class WorkflowEngine implements WorkflowEnginePort {
  constructor(
    private readonly workflows: WorkflowRepository,
    private readonly adapters: WorkflowEntityRegistry,
    private readonly records: TransitionRecordsRepository,
    private readonly numbers: NumberSeriesService,
    private readonly conditions: ConditionEvaluator,
    @Inject(NUMBER_ISSUE) private readonly numberIssue: NumberIssue,
    private readonly steps: StepRunner,
  ) {}

  lock(tx: TransactionClient, entityId: string, category: ProcessCategory): Promise<void> {
    return this.adapters.get(category).lock(tx, entityId);
  }

  /** От кого ждут кнопку (#463, ADR-0026): `awaitingOf`. */
  awaiting(tx: TransactionClient, entityId: string, category: ProcessCategory): Promise<string[]> {
    return awaitingOf(tx, this.adapters.get(category), this.workflows, entityId);
  }

  available(
    tx: TransactionClient,
    entityId: string,
    category: ProcessCategory,
    actor: WorkflowActor,
  ): Promise<WorkflowTransition[]> {
    return computeAvailableTransitions(this.readDeps(), tx, entityId, category, actor);
  }

  /** Действия текущего статуса для панели карточки (#633). */
  availableActions(
    tx: TransactionClient,
    entityId: string,
    category: ProcessCategory,
    actor: WorkflowActor,
  ): Promise<WorkflowAction[]> {
    return computeAvailableActions(this.readDeps(), tx, entityId, category, actor);
  }

  /** Батч-вычисление переходов, действий и кнопок сбора для страницы записей (PERF-01). */
  availableBundleBatch(
    tx: TransactionClient,
    entityIds: readonly string[],
    category: ProcessCategory,
    actor: WorkflowActor,
  ): Promise<Map<string, AvailableBundle>> {
    return computeAvailableBundleBatch(this.readDeps(), tx, entityIds, category, actor);
  }

  private readDeps() {
    return { workflows: this.workflows, adapters: this.adapters, conditions: this.conditions };
  }

  async execute(
    tx: TransactionClient,
    entityId: string,
    category: ProcessCategory,
    actor: WorkflowActor,
    choice: TransitionChoice,
    opts: {
      override?: boolean;
      reason?: string;
      form?: TransitionFormInput;
      confirmEmptyNumberParts?: boolean;
      pressCompletion?: boolean;
      /** Перевод шагом кнопки или правилом (#634): от имени системы —
       *  условия «кто» и сбор отметок не действуют, проверки (гейты)
       *  действуют; шаги кнопки цели — только с отметкой «запускать».
       *  `chain` — наследованная глубина цепочки правил (защита от цикла). */
      automation?: { depth: number; runSteps: boolean; chain?: number };
    } = {},
  ): Promise<TransitionExecution> {
    const adapter = this.adapters.get(category);
    await adapter.lock(tx, entityId);
    const subject0 = await this.subjectWithPermissions(tx, entityId, category, actor);
    const workflow = await this.workflows.load(subject0.workflowId, tx);
    // Матрица «актор — утверждающий» в execute без живых причин проверок
    // (#635): до окна они не вычислены — сознательно не подаём (как было).
    const targetCtx = approverContext(workflow, subject0);
    // Условия records/formula (#635) — ДО окна, по состоянию до него (как
    // условия «кто»): кнопку с ложным условием актор даже не выбирает.
    const conditionGates = await engineGates(
      this.conditions,
      tx,
      workflow,
      subject0,
      entityId,
      category,
      actor,
      false,
    );
    const candidates = outgoingTransitions(
      workflow.transitions,
      subject0.facts,
      workflow.stages,
      targetCtx,
    )
      .filter(
        (t) =>
          canShow(t, subject0, conditionGates.conditionsPass) ||
          opts.automation !== undefined ||
          // Кворум сбора (#434): коллективная кнопка исполняется движком
          // ровно один раз, даже если обычные условия «кто» не про актора.
          (opts.pressCompletion === true && t.press !== null && t.press !== undefined),
      )
      .filter((t) => this.matches(t, choice, subject0, workflow, targetCtx));
    if (candidates.length === 0) {
      // Имя текущего статуса — клиент собирает понятную строку (I15):
      // «Из статуса «В работе» так перейти нельзя» (перенос в «Моём плане»).
      const from = workflow.stages.find((s) => s.id === subject0.stageId);
      throw new DomainException(
        ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED,
        'Transition not allowed',
        {
          ...(from ? { fromStageName: from.name } : {}),
        },
      );
    }

    const picked = exec.pickTransition(
      candidates,
      choice,
      opts.form,
      opts.automation !== undefined,
    );
    // Коллективная кнопка (#434/#448): автоматика её не жмёт (отметки ставят
    // люди, шаг правила или кнопки получает отказ `blocked`), человек —
    // только через сбор отметок. Проверка — и на выбранной кнопке, и на
    // исполняемой (ниже): запасная кнопка DnD не проскакивает гвард.
    exec.assertCollectivePress(picked, subject0, opts);
    const applied = await exec.applyWindowForm(
      adapter,
      this.subjectWithPermissions.bind(this),
      category,
      tx,
      entityId,
      actor,
      picked,
      opts.form,
      subject0.facts,
      opts.pressCompletion === true,
      // Перевод шагом/правилом (#634): окно пишется от имени системы.
      opts.automation !== undefined,
    );
    // Гейты видят факты после окна; условия «кто» — по состоянию до окна.
    const subject1 = exec.hasApplied(applied)
      ? await this.subjectWithPermissions(tx, entityId, category, actor)
      : subject0;
    // Роли/права — до окна (окно не делает актора утверждающим), факты — после.
    const targetCtx1 = approverContext(workflow, {
      ...subject1,
      roles: subject0.roles,
      permissions: subject0.permissions,
      // Решающие (#433): состояние ДО окна — окно не делает актора решающим
      // и не снимает вакансию.
      deciderFacts: subject0.deciderFacts,
      vacantDeciderTransitionIds: subject0.vacantDeciderTransitionIds,
    });
    // Выбранная кнопка — первой: DnD предпочёл кандидата без обязательного
    // окна, и гейты не должны «переиграть» выбор на другую кнопку.
    const ordered = [picked, ...candidates.filter((t) => t.id !== picked.id)];
    // Причины records/formula (#635) — ПОСЛЕ окна по живым данным: окно могло
    // закрыть условие (итог, время, поля). Свежий рантайм — кэш выбора
    // рантайма до окна протух после записи окна.
    const liveGates = await engineGates(
      this.conditions,
      tx,
      workflow,
      subject1,
      entityId,
      category,
      actor,
      true,
    );
    const scored = ordered.map((t) => ({
      t,
      reasons: [
        ...evaluateValidators(t.rules, subject1.facts, liveGates.validatorReason),
        ...vacancyReasons(t, subject1, conditionGates.conditionsPass),
      ],
    }));
    const pick = scored.find((s) => s.reasons.length === 0) ?? scored[0]!;
    // Исполняется не всегда выбранная кнопка (#448): запасная кнопка DnD и
    // «Моего плана» проходит те же гварды коллективного нажатия — иначе
    // автоматика или человек без кворума исполнили бы сбор в обход.
    if (pick.t.id !== picked.id) exec.assertCollectivePress(pick.t, subject0, opts);
    if (pick.reasons.length > 0) {
      assertGateOverride(
        pick.reasons,
        subject1,
        actor.id,
        liveGates,
        pick.t.rules.validators,
        opts,
      );
    }
    // Заменная кнопка DnD (#866, AUD-008): окно и замки — той кнопки, чьи
    // гейты прошли. Окно уже применено для picked; запасная кнопка с
    // обязательным окном не исполняется без формы (жест её не открывает).
    if (pick.t.id !== picked.id) exec.assertFallbackWindow(pick.t);
    // Замки исполняемой кнопки (#496, Р4): «Закрепить после нажатия» — в той
    // же транзакции, что и переход; откат перехода откатывает и замок. Замки
    // выключенного окна не действуют (В13) — как и в проверке документа.
    if (pick.t.form?.enabled && pick.t.form.locks?.length) {
      await adapter.applyLocks?.(tx, entityId, actor.id, pick.t.form.locks, {
        transitionId: pick.t.id,
        transitionName: pick.t.name,
      });
    }
    const targetFacts = {
      ...subject1.facts,
      creatorIsAssignee: subject0.facts.creatorIsAssignee,
    };
    const target = this.stage(
      workflow,
      effectiveTargetId(pick.t, targetFacts, workflow.stages, targetCtx1),
    );
    // Пост-действие «Присвоить номер» (#55, Р1): номер выдаётся в этой же
    // транзакции ДО смены стадии — откат перехода не сдвигает счётчик.
    const numbering = await exec.assignNumber(this.numbers, tx, subject1, pick.t);
    // Пост-функция «Присвоить номер» с полем-счётчиком (#630): план ВСЕХ
    // номеров ИСПОЛНЯЕМОЙ кнопки — после окна (его значения видны вставкам),
    // до смены стадии. Нет места/пустая вставка — 409, действие откатывается.
    const assignedNumbers = await exec.issueButtonNumbers(
      tx,
      this.numberIssue,
      adapter,
      entityId,
      pick.t,
      opts,
      actor,
    );
    const recordId = randomUUID();
    const fromStage =
      workflow.stages.find((s) => s.id === subject0.stageId) ??
      (await this.workflows.findStageById(subject0.stageId, tx));
    const adminBypass =
      opts.automation === undefined &&
      opts.pressCompletion !== true &&
      subject0.bypassConditions &&
      !conditionsWithoutBypass(pick.t.rules, subject0, conditionGates.conditionsPass);
    const stageIndex = buildStageFlagIndex(workflow.stages);
    const targetStage = { ...target, isResultIssued: stageIndex.issuedStageIds.has(target.id) };
    await adapter.applyStage(tx, entityId, targetStage, actor.id, {
      transitionId: pick.t.id,
      cause: 'transition',
      overriddenGates: pick.reasons.map((r) => r.kind),
      overrideReason: pick.reasons.length > 0 ? opts.reason?.trim() : undefined,
      ...(adminBypass ? { adminBypass: true } : {}),
      ...(opts.form?.pressReturnUserIds
        ? { pressReturnUserIds: opts.form.pressReturnUserIds }
        : {}),
      wasDeciderOfTransition:
        subject0.deciderFacts !== undefined &&
        pick.t.rules.conditions.some(
          (condition) =>
            condition.kind === 'decider_in' &&
            matchesDecider(condition.source, subject0.deciderFacts!),
        ),
      recordId,
      transitionName: pick.t.name,
      fromStageName: fromStage?.name,
      comment: opts.form?.comment,
      commentLabel: exec.commentLabelOf(pick.t),
      result: applied.result ?? undefined,
      ...(Object.keys(applied.fields).length > 0 ? { fieldChanges: applied.fields } : {}),
      ...(numbering ? { numbering } : {}),
    } satisfies WorkflowStageChangeMeta);
    await this.records.insert(tx, {
      id: recordId,
      entityKind: category,
      entityId,
      transitionId: pick.t.id,
      fromStageId: subject0.stageId,
      toStageId: target.id,
      actorId: actor.id,
      rule: null,
      recordKind: 'transition',
      participantId: null,
      comment: opts.form?.comment ?? null,
      resultId: applied.result?.resultId ?? null,
      fields: numbering
        ? { ...applied.fields, number: { from: null, to: numbering.display } }
        : applied.fields,
      timeEntryId: applied.timeEntryId,
    });
    // Шаги кнопки (#634) — после смены статуса и журнала, по порядку, в этой
    // же транзакции: ошибка шага откатывает нажатие целиком.
    if (opts.automation === undefined || opts.automation.runSteps) {
      await runButtonSteps(
        this.steps,
        this,
        tx,
        entityId,
        category,
        actor,
        pick.t.rules.steps,
        {
          kind: 'button',
          buttonKind: 'transition',
          id: pick.t.id,
          name: pick.t.name,
        },
        opts.automation?.depth ?? 0,
        opts.automation ? undefined : opts.form?.steps,
        opts.automation?.chain,
      );
    }
    return {
      stage: target,
      recordId,
      ...(Object.keys(assignedNumbers).length > 0
        ? {
            assignedNumbers: Object.entries(assignedNumbers).map(([fieldId, display]) => ({
              fieldId,
              display,
            })),
          }
        : {}),
    };
  }

  /**
   * Нажатие действия (#633): окно, номера, запись в журнал и шаги (#634) —
   * статус НЕ меняется.
   */
  async pressAction(
    tx: TransactionClient,
    entityId: string,
    category: ProcessCategory,
    actor: WorkflowActor,
    actionId: string,
    opts: {
      form?: TransitionFormInput;
      override?: boolean;
      reason?: string;
      confirmEmptyNumberParts?: boolean;
    } = {},
  ): Promise<{
    actionName: string;
    stageName: string;
    recordId: string;
    fields: Record<string, unknown>;
    commentLabel?: string;
    result?: { resultId: string; fileCount: number; messageCount: number };
    overriddenGates?: string[];
    overrideReason?: string;
    adminBypass?: boolean;
  }> {
    const adapter = this.adapters.get(category);
    await adapter.lock(tx, entityId);
    const subject = await this.subjectWithPermissions(tx, entityId, category, actor);
    const workflow = await this.workflows.load(subject.workflowId, tx);
    // Условия records/formula (#635) — до окна, как у перехода.
    const conditionGates = await engineGates(
      this.conditions,
      tx,
      workflow,
      subject,
      entityId,
      category,
      actor,
      false,
    );
    // «В любом статусе» не работает в закрытой записи (решение 16.11):
    // действие, привязанное к её статусу явно, — работает.
    const currentStage = this.stage(workflow, subject.stageId);
    const action = workflow.actions.find(
      (a) =>
        a.id === actionId &&
        (a.stageId === null
          ? !isFinalState(currentStage.systemState)
          : a.stageId === subject.stageId),
    );
    if (!action || !canShow(action, subject, conditionGates.conditionsPass)) {
      throw new DomainException(ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED, 'Action not allowed');
    }
    // Окно действия — та же граница, что у перехода: состав ввода сверяется
    // с настройкой окна (иначе обязательные разделы обходились бы пустым
    // телом, а лишние поля писались мимо окна).
    const asTransition = action as unknown as TransitionDef;
    exec.assertFormAllowed(asTransition, opts.form);
    const applied = await exec.applyWindowForm(
      adapter,
      this.subjectWithPermissions.bind(this),
      category,
      tx,
      entityId,
      actor,
      asTransition,
      opts.form,
      subject.facts,
    );
    // Гейты — ПОСЛЕ окна (как у перехода): данные, которые закрывают условие
    // (итог, время, поля), пишет само окно. Перечитываем субъект в той же
    // транзакции; отказ откатит окно вместе с записью.
    const subjectAfter = await this.subjectWithPermissions(tx, entityId, category, actor);
    const liveGates = await engineGates(
      this.conditions,
      tx,
      workflow,
      subjectAfter,
      entityId,
      category,
      actor,
      true,
    );
    const gateReasons = evaluateValidators(
      action.rules,
      subjectAfter.facts,
      liveGates.validatorReason,
    );
    // Обход гейта с причиной — как у перехода (#635, единая модель): право
    // task.override_gate + непустая причина. Без обхода — 409 с причинами.
    if (gateReasons.length > 0) {
      assertGateOverride(
        gateReasons,
        subjectAfter,
        actor.id,
        liveGates,
        action.rules.validators,
        opts,
      );
    }
    if (action.form.enabled && action.form.locks?.length) {
      await adapter.applyLocks?.(tx, entityId, actor.id, action.form.locks, {
        transitionId: action.id,
        transitionName: action.name,
      });
    }
    // «Присвоить номер» действия (#634, CTR-04): пробрасываем `confirmEmptyNumberParts`.
    await exec.issueButtonNumbers(
      tx,
      this.numberIssue,
      adapter,
      entityId,
      asTransition,
      { confirmEmptyNumberParts: opts.confirmEmptyNumberParts },
      actor,
    );
    const recordId = randomUUID();
    await this.records.insert(tx, {
      id: recordId,
      entityKind: category,
      entityId,
      transitionId: null,
      actionId: action.id,
      fromStageId: subject.stageId,
      toStageId: subject.stageId,
      actorId: actor.id,
      rule: null,
      recordKind: 'action',
      participantId: null,
      comment: opts.form?.comment ?? null,
      resultId: applied.result?.resultId ?? null,
      fields: applied.fields,
      timeEntryId: applied.timeEntryId,
    });
    await runButtonSteps(
      this.steps,
      this,
      tx,
      entityId,
      category,
      actor,
      action.rules.steps,
      {
        kind: 'button',
        buttonKind: 'action',
        id: action.id,
        name: action.name,
      },
      0,
      opts.form?.steps,
    );
    const adminBypass =
      subject.bypassConditions &&
      !conditionsWithoutBypass(action.rules, subject, conditionGates.conditionsPass);
    return {
      actionName: action.name,
      stageName: this.stage(workflow, subject.stageId).name,
      recordId,
      fields: applied.fields,
      ...(exec.commentLabelOf(asTransition)
        ? { commentLabel: exec.commentLabelOf(asTransition) }
        : {}),
      ...(applied.result ? { result: applied.result } : {}),
      ...(gateReasons.length > 0
        ? {
            overriddenGates: gateReasons.map((r) => r.kind),
            ...(opts.reason?.trim() ? { overrideReason: opts.reason.trim() } : {}),
          }
        : {}),
      ...(adminBypass ? { adminBypass: true } : {}),
    };
  }

  private matches(
    t: TransitionDef,
    choice: TransitionChoice,
    subject: WorkflowActorSubject,
    workflow: LoadedWorkflow,
    ctx: TargetContext,
  ): boolean {
    return matchesChoice(t, choice, subject.facts, workflow.stages, ctx, (id) =>
      this.stage(workflow, id),
    );
  }

  private stage(workflow: LoadedWorkflow, id: string): StageRow {
    const stage = workflow.stages.find((s) => s.id === id);
    if (!stage) throw DomainException.notFound('Stage not found');
    return stage;
  }

  /** Субъект адаптера + права актора: условия `permission` проверяет движок,
   *  и в `available`, и в `execute` — иначе кнопка видна, а нажатие падает. */
  private async subjectWithPermissions(
    tx: TransactionClient,
    entityId: string,
    category: ProcessCategory,
    actor: WorkflowActor,
  ): Promise<EngineSubject> {
    const subject = await this.adapters.get(category).subject(tx, entityId, actor);
    return { ...subject, permissions: actor.permissions };
  }
}
