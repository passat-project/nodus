/* eslint-disable nodus-internal/max-lines-warn -- движок перехода (#630): план номеров кнопки — до применения окна */
import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  isFinalState,
  lockFieldFilled,
  matchesDecider,
  windowWritableKeys,
  type ProcessCategory,
  type TransitionFormInput,
  type WorkflowAction,
  type WorkflowTransition,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import type {
  WorkflowActor,
  WorkflowActorSubject,
  WorkflowFormApplied,
  WorkflowFormMeta,
  WorkflowGateFacts,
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
import { assertGateOverride, engineGates } from './gate-runtime.js';
import {
  canShow,
  actionOptions,
  transitionOptions,
  vacancyReasons,
  type GateRuntime,
} from './transition-availability.js';
import * as exec from './transition-execution-helpers.js';
import { windowOf } from '../transition-form.js';
import { WorkflowEntityRegistry } from './entity-adapter.registry.js';
import { StepRunner, type StepOwner } from '../steps/step-runner.service.js';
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

  async available(
    tx: TransactionClient,
    entityId: string,
    category: ProcessCategory,
    actor: WorkflowActor,
  ): Promise<WorkflowTransition[]> {
    const { workflow, subject } = await this.context(tx, entityId, category, actor);
    const gates = await engineGates(
      this.conditions,
      tx,
      workflow,
      subject,
      entityId,
      category,
      actor,
      true,
    );
    // Матрица «актор — утверждающий» (#430) видит живые причины проверок
    // (#635): непройденная проверка целевой кнопки не делает актора
    // утверждающим (в available причины уже вычислены).
    return this.options(
      workflow,
      subject,
      approverContext(workflow, subject, gates.validatorReason),
      gates,
    );
  }

  /** Действия текущего статуса для панели карточки (#633): видимые актору,
   *  свои раньше «из любого», окно — если включено. */
  async availableActions(
    tx: TransactionClient,
    entityId: string,
    category: ProcessCategory,
    actor: WorkflowActor,
  ): Promise<WorkflowAction[]> {
    const { workflow, subject } = await this.context(tx, entityId, category, actor);
    const gates = await engineGates(
      this.conditions,
      tx,
      workflow,
      subject,
      entityId,
      category,
      actor,
      true,
    );
    return actionOptions(workflow, subject, gates);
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
       *  действуют; шаги кнопки цели — только с отметкой «запускать». */
      automation?: { depth: number; runSteps: boolean };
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

    const picked = exec.pickTransition(candidates, choice, opts.form);
    // Коллективную кнопку нельзя выполнить обычным нажатием, пока открыт
    // раунд сбора: она собирает отметки, а переход выполняет движок при
    // кворуме (pressCompletion). Нет раунда (источники пусты/старая задача) —
    // кнопка работает как обычная.
    if (
      picked.press &&
      opts.pressCompletion !== true &&
      opts.automation === undefined &&
      subject0.pressRoundExists !== false
    ) {
      throw new DomainException(
        ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED,
        'Collective transition requires press quorum',
      );
    }
    const applied = await this.applyForm(
      adapter,
      category,
      tx,
      entityId,
      actor,
      picked,
      opts.form,
      subject0.facts,
      opts.pressCompletion === true,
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
    // Пост-функция «Присвоить номер» с полем-счётчиком (#630): план ВСЕХ
    // номеров ИСПОЛНЯЕМОЙ кнопки — после окна (его значения видны вставкам),
    // до смены стадии. Нет места/пустая вставка — 409, действие откатывается.
    const numberPlan = await exec.planTransitionNumbers(
      tx,
      this.numberIssue,
      adapter,
      entityId,
      pick.t,
      opts,
      actor,
    );
    // Пост-действие «Присвоить номер» (#55, Р1): номер выдаётся в этой же
    // транзакции ДО смены стадии — откат перехода не сдвигает счётчик.
    const numbering = await exec.assignNumber(this.numbers, tx, subject1, pick.t);
    const assignedNumbers = numberPlan.ok ? await numberPlan.issue(tx, entityId) : {};
    if (numberPlan.ok && Object.keys(assignedNumbers).length > 0) {
      await adapter.applyNumbers?.(tx, entityId, actor.id, assignedNumbers);
    }
    const recordId = randomUUID();
    const fromStage =
      workflow.stages.find((s) => s.id === subject0.stageId) ??
      (await this.workflows.findStageById(subject0.stageId, tx));
    await adapter.applyStage(tx, entityId, target, actor.id, {
      transitionId: pick.t.id,
      cause: 'transition',
      overriddenGates: pick.reasons.map((r) => r.kind),
      overrideReason: pick.reasons.length > 0 ? opts.reason?.trim() : undefined,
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
      await this.runSteps(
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
    opts: { form?: TransitionFormInput; override?: boolean; reason?: string } = {},
  ): Promise<{
    actionName: string;
    stageName: string;
    recordId: string;
    fields: Record<string, unknown>;
    commentLabel?: string;
    result?: { resultId: string; fileCount: number; messageCount: number };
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
    const applied = await this.applyForm(
      adapter,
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
    // «Присвоить номер» действия (#634): тот же план, что у перехода.
    const numberPlan = await exec.planTransitionNumbers(
      tx,
      this.numberIssue,
      adapter,
      entityId,
      asTransition,
      {},
      actor,
    );
    const assignedNumbers = numberPlan.ok ? await numberPlan.issue(tx, entityId) : {};
    if (numberPlan.ok && Object.keys(assignedNumbers).length > 0) {
      await adapter.applyNumbers?.(tx, entityId, actor.id, assignedNumbers);
    }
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
    await this.runSteps(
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
    );
    return {
      actionName: action.name,
      stageName: this.stage(workflow, subject.stageId).name,
      recordId,
      fields: applied.fields,
      ...(exec.commentLabelOf(asTransition)
        ? { commentLabel: exec.commentLabelOf(asTransition) }
        : {}),
      ...(applied.result ? { result: applied.result } : {}),
    };
  }

  /** Шаги владельца (#634): хозяин — эта запись; перевод записей шагом —
   *  этот же движок от имени системы (каскад ограничен глубиной). */
  private async runSteps(
    tx: TransactionClient,
    entityId: string,
    category: ProcessCategory,
    actor: WorkflowActor,
    steps: TransitionDef['rules']['steps'],
    owner: StepOwner,
    depth: number,
  ): Promise<void> {
    if (category !== 'task' && category !== 'letter') return;
    await this.steps.run(tx, steps, {
      host: { kind: category, id: entityId },
      actor,
      owner,
      depth,
      transition: async (innerTx, record, choice, o) => {
        await this.execute(innerTx, record.id, record.kind, actor, choice, {
          ...(o.form ? { form: o.form } : {}),
          automation: { depth: o.depth, runSteps: o.runSteps },
        });
      },
    });
  }

  /** Выбор кнопки и сверка окна — `exec.pickTransition` /
   *  `exec.assertFormAllowed` (#378/#380, лимит I5 движка). */

  private async applyForm(
    adapter: ReturnType<WorkflowEntityRegistry['get']>,
    category: ProcessCategory,
    tx: TransactionClient,
    entityId: string,
    actor: WorkflowActor,
    t: TransitionDef,
    form: TransitionFormInput | undefined,
    facts: WorkflowGateFacts,
    pressCompletion = false,
  ): Promise<WorkflowFormApplied> {
    if (!form || Object.keys(form).length === 0) return exec.EMPTY_APPLIED;
    const meta = this.formMeta(t, facts, pressCompletion);
    // Раздел «Трудозатраты» режима «если ещё не списаны»: сервер решает по
    // факту, а не по вере клиента (запись времени не задваивается).
    if (form.time && t.form?.enabled) {
      const section = t.form.sections.find((s) => s.kind === 'time');
      if (section?.kind === 'time' && section.mode === 'if_empty') {
        const subject = await this.subjectWithPermissions(tx, entityId, category, actor);
        if (subject.facts.spentMinutes > 0) {
          const rest = { ...form };
          delete rest.time;
          if (Object.keys(rest).length === 0) return exec.EMPTY_APPLIED;
          return adapter.applyForm(tx, entityId, actor, rest, meta);
        }
      }
    }
    return adapter.applyForm(tx, entityId, actor, form, meta);
  }

  /** Ключи окна, которые оно пишет мимо замка записи (#496, Р4, В10):
   *  настроенный раздел «Поля» и пустые поля из условия «Заполнены поля».
   *  Факты — состояние ДО окна (окно не даёт права писать закреплённое). */
  private formMeta(
    t: TransitionDef,
    facts: WorkflowGateFacts,
    pressCompletion = false,
  ): WorkflowFormMeta {
    const { sections } = windowOf(t.form, t.rules);
    return {
      writableKeys: windowWritableKeys(sections, (key) => lockFieldFilled(key, facts)),
      ...(pressCompletion ? { pressCompletion: true } : {}),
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

  private options(
    workflow: LoadedWorkflow,
    subject: EngineSubject,
    ctx: TargetContext,
    gates?: GateRuntime,
  ): WorkflowTransition[] {
    return transitionOptions(workflow, subject, ctx, (id) => this.stage(workflow, id), gates);
  }

  /** Условия «кто» без обхода, вакансия и видимость кнопки — в
   *  transition-availability.ts (#433): движок только применяет. */

  private stage(workflow: LoadedWorkflow, id: string): StageRow {
    const stage = workflow.stages.find((s) => s.id === id);
    if (!stage) throw DomainException.notFound('Stage not found');
    return stage;
  }

  private async context(
    tx: TransactionClient,
    entityId: string,
    category: ProcessCategory,
    actor: WorkflowActor,
  ): Promise<{ workflow: LoadedWorkflow; subject: EngineSubject }> {
    const subject = await this.subjectWithPermissions(tx, entityId, category, actor);
    return { workflow: await this.workflows.load(subject.workflowId, tx), subject };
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
