/* eslint-disable nodus-internal/max-lines-warn -- движок перехода и действия: порядок нажатия (окно → гейты → номера → статус → журнал → шаги #634) читается одним файлом */
import { awaitingOf, awaitingTargets } from './awaiting-roles.js';
import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  ErrorCode,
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
import {
  PROJECT_SCHEME_BUTTONS,
  type ProjectSchemeButtonsPort,
} from '../../../../core/ports/project-scheme-buttons.port.js';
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
import { executeWorkflowAction } from './workflow-engine-action-exec.js';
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
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  /** Ленивое чтение порта связей «по кнопке» схемы проекта без цикла модулей (#38 п.8). */
  private get schemeButtons(): ProjectSchemeButtonsPort | null {
    if (!this.moduleRef) return null;
    try {
      return this.moduleRef.get<ProjectSchemeButtonsPort>(PROJECT_SCHEME_BUTTONS, {
        strict: false,
      });
    } catch {
      return null;
    }
  }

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
      /** Идентификатор последнего сдавшего участника при закрытии кворума снятием. */
      lastPressedUserId?: string;
      /** Перевод шагом кнопки или правилом (#634): от имени системы —
       *  условия «кто» и сбор отметок не действуют, проверки (гейты)
       *  действуют; шаги кнопки цели — только с отметкой «запускать».
       *  `chain` — наследованная глубина цепочки правил (защита от цикла). */
      automation?: {
        depth: number;
        runSteps: boolean;
        chain?: number;
        budget?: { opsRemaining: number };
        sharedCache?: unknown;
      };
    } = {},
  ): Promise<TransitionExecution> {
    const adapter = this.adapters.get(category);
    await adapter.lock(tx, entityId);
    const subject0 = await this.subjectWithPermissions(tx, entityId, category, actor);
    // Разделяемая блокировка маршрута сериализует переход с параллельной публикацией.
    await this.workflows.lockForShare?.(tx, subject0.workflowId);
    const workflow = await this.workflows.load(subject0.workflowId, tx);
    // Условия records/formula (#635) — ДО окна, по состоянию до него (как
    // условия «кто»). Если в маршруте есть `route_if: approver_is_actor`, сразу
    // вычисляем и валидаторы, чтобы `approverContext` совпадал с `available` (#1440).
    const hasApproverRoute = workflow.transitions.some((t) =>
      t.rules.steps.some((step) => step.kind === 'route_if' && step.when === 'approver_is_actor'),
    );
    const conditionGates = await engineGates(
      this.conditions,
      tx,
      workflow,
      subject0,
      entityId,
      category,
      actor,
      hasApproverRoute,
    );
    const targetCtx = approverContext(
      workflow,
      subject0,
      conditionGates.validatorReason,
      conditionGates.conditionsPass,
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

    let extraAllowedStepIds: Set<string> | undefined;
    if (
      !opts.automation &&
      this.schemeButtons &&
      (category === 'task' || category === 'project') &&
      'transitionId' in choice &&
      opts.form?.steps &&
      Object.keys(opts.form.steps).length > 0
    ) {
      const inputs = await this.schemeButtons.inputsForButton(
        tx,
        category === 'task'
          ? { kind: 'task_transition', taskId: entityId, transitionId: candidates[0]!.id }
          : { kind: 'project_transition', projectId: entityId, transitionId: candidates[0]!.id },
        actor,
      );
      extraAllowedStepIds = new Set(inputs.map((item) => item.stepId));
    }
    const hasTargetPress = (t: TransitionDef): boolean =>
      workflow.transitions.some((next) => next.fromStageId === t.toStageId && next.press != null);
    const picked = exec.pickTransition(
      candidates,
      choice,
      opts.form,
      opts.automation !== undefined,
      extraAllowedStepIds,
      hasTargetPress,
    );
    // Коллективная кнопка (#434/#448): автоматика её не жмёт (отметки ставят
    // люди, шаг правила или кнопки получает отказ `blocked`), человек —
    // только через сбор отметок. Явный выбор проверяем сразу; DnD-выбор —
    // после скоринга, чтобы непройденный гейт коллективной кнопки не мешал
    // исполнить обычную запасную (#1109).
    if ('transitionId' in choice) exec.assertCollectivePress(picked, subject0, opts);
    const applied = await exec.applyWindowForm(
      adapter,
      tx,
      entityId,
      actor,
      picked,
      opts.form,
      subject0.facts,
      opts.pressCompletion === true,
      // Перевод шагом/правилом (#634): окно пишется от имени системы.
      opts.automation !== undefined,
      opts.lastPressedUserId,
    );
    // Гейты видят факты после окна; условия «кто» и вакансии — по состоянию до окна (#1440).
    const subject1 = exec.hasApplied(applied)
      ? await this.subjectWithPermissions(tx, entityId, category, actor)
      : subject0;
    // Причины records/formula (#635) — ПОСЛЕ окна по живым данным: окно могло
    // закрыть условие (итог, время, поля), но право обхода гейтов всегда
    // берётся из до-оконного `subject0`, чтобы ввод окна не повышал права.
    const liveGates =
      exec.hasApplied(applied) || !hasApproverRoute
        ? await engineGates(
            this.conditions,
            tx,
            workflow,
            subject0,
            entityId,
            category,
            actor,
            true,
          )
        : conditionGates;
    // Роли/права — до окна (окно не делает актора утверждающим), факты и живые
    // валидаторы — после, чтобы `execute` совпадал с `available` (#1440).
    const targetCtx1 = approverContext(
      workflow,
      {
        ...subject1,
        roles: subject0.roles,
        permissions: subject0.permissions,
        // Решающие (#433): состояние ДО окна — окно не делает актора решающим
        // и не снимает вакансию.
        deciderFacts: subject0.deciderFacts,
        vacantDeciderTransitionIds: subject0.vacantDeciderTransitionIds,
      },
      liveGates.validatorReason,
      conditionGates.conditionsPass,
    );
    // Выбранная кнопка — первой: DnD предпочёл кандидата без обязательного
    // окна, и гейты не должны «переиграть» выбор на другую кнопку.
    const ordered = [picked, ...candidates.filter((t) => t.id !== picked.id)];
    const scored = await Promise.all(
      ordered.map(async (t) => {
        // Доменные гейты адаптера (например `scheme_milestone` у проекта) проверяются
        // ПОСЛЕ `canShow` и выбора перехода, чтобы закрыть все пути обхода и не раскрывать счётчик без прав.
        const extraGateReasons = adapter.transitionGateReasons
          ? await adapter.transitionGateReasons(tx, entityId, { id: t.id, name: t.name }, actor)
          : [];
        return {
          t,
          reasons: [
            ...evaluateValidators(t.rules, subject1.facts, liveGates.validatorReason),
            // Вакансия решающего оценивается по состоянию ДО окна (`subject0`, #1440).
            ...vacancyReasons(t, subject0),
            ...extraGateReasons,
          ],
        };
      }),
    );
    const pick = scored.find((s) => s.reasons.length === 0) ?? scored[0]!;
    // Исполняется не всегда выбранная кнопка (#448): запасная кнопка DnD и
    // «Моего плана» проходит те же гварды коллективного нажатия — иначе
    // автоматика или человек без кворума исполнили бы сбор в обход. Гвард —
    // на ФАКТИЧЕСКОЙ кнопке, а не на первой: коллективная с непройденным
    // гейтом уступает обычной запасной (#1109).
    exec.assertCollectivePress(pick.t, subject0, opts);
    if (pick.reasons.length > 0) {
      // Право обхода гейтов оценивается строго по до-оконному `subject0`.
      assertGateOverride(
        pick.reasons,
        subject0,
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
    // Пост-действие «Присвоить номер» (#55, Р1, #1706 W17-04): номер выдаётся
    // в этой же транзакции ДО смены стадии с фиксацией host в `number_assignments`.
    const numbering = await exec.assignNumber(this.numbers, tx, subject1, pick.t, {
      kind: category,
      id: entityId,
      actorId: actor.id,
    });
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
    const allOverriddenGates = pick.reasons.map((r) => r.kind);
    const nextAwaitingRoles = awaitingTargets(workflow, target.id, {
      defaultActionRole: adapter.defaultActionRole,
    }).roles;
    await adapter.applyStage(tx, entityId, targetStage, actor.id, {
      transitionId: pick.t.id,
      cause: 'transition',
      overriddenGates: allOverriddenGates,
      overrideReason: allOverriddenGates.length > 0 ? opts.reason?.trim() : undefined,
      ...(adminBypass ? { adminBypass: true } : {}),
      ...(opts.automation !== undefined ? { automation: true } : {}),
      ...(nextAwaitingRoles.length > 0 ? { awaitingRoles: nextAwaitingRoles } : {}),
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
      ...(opts.lastPressedUserId ? { lastPressedUserId: opts.lastPressedUserId } : {}),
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
        opts.automation ? undefined : opts.form?.projectComposition,
        opts.automation
          ? { budget: opts.automation.budget, sharedCache: opts.automation.sharedCache }
          : undefined,
      );
      // Связи «по кнопке» схемы проекта (#38 п.8): после собственных шагов кнопки, в той же tx.
      if (
        !opts.automation &&
        this.schemeButtons &&
        (category === 'task' || category === 'project')
      ) {
        await this.schemeButtons.executeForButton(
          tx,
          category === 'task'
            ? { kind: 'task_transition', taskId: entityId, transitionId: pick.t.id }
            : { kind: 'project_transition', projectId: entityId, transitionId: pick.t.id },
          actor,
          opts.form?.steps,
        );
      }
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
    const res = await executeWorkflowAction(
      {
        engine: this,
        adapters: this.adapters,
        workflows: this.workflows,
        records: this.records,
        conditions: this.conditions,
        steps: this.steps,
        numberIssue: this.numberIssue,
        schemeButtons: this.schemeButtons,
        subjectWithPermissions: this.subjectWithPermissions.bind(this),
        stage: this.stage.bind(this),
      },
      tx,
      entityId,
      category,
      actor,
      actionId,
      opts,
    );
    if (this.schemeButtons && (category === 'task' || category === 'project')) {
      await this.schemeButtons.executeForButton(
        tx,
        category === 'task'
          ? { kind: 'task_action', taskId: entityId, actionId }
          : { kind: 'project_action', projectId: entityId, actionId },
        actor,
        opts.form?.steps,
      );
    }
    return res;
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
