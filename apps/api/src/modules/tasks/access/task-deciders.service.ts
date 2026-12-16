import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { matchesDecider, type DeciderSource, type ProjectRole } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../../core/ports/org-structure.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  WORKFLOW_RULES_READER,
  type WorkflowDeciderTransition,
  type WorkflowRulesReader,
} from '../../workflows/ports/workflow-rules-reader.port.js';
import {
  buildDeciderFacts,
  deciderSourceNeeds,
  userFieldIdsOf,
  type DeciderTaskContext,
  type DeciderTaskRow,
} from './task-decider-facts.js';
import { TaskDeciderRecipients, applicable } from './task-decider-recipients.service.js';
import { TaskDecidersRepository } from './task-deciders.repository.js';

/** TTL кэша видимости решающего: фиды терпят окно, карточка — тоже (5 с). */
const CACHE_TTL_MS = 5_000;
/** TTL общего кэша задач-кандидатов между сотрудниками (3 с, PERF-04). */
const CANDIDATES_TTL_MS = 3_000;
/** Потолок записей кэша решающих в памяти (защита от утечек при росте штата). */
const MAX_CACHE_ENTRIES = 500;

/** Реестр живых инстансов TaskDeciders (TasksModule + TasksPortsModule) для единого сброса кэша (#1616). */
const liveDeciderInstances = new Set<WeakRef<TaskDeciders>>();

/** Сбрасывает кэш решающих и кандидатов во всех инстансах сервиса после мутации задачи. */
export function invalidateAllTaskDecidersCaches(userIds?: readonly string[]): void {
  for (const ref of liveDeciderInstances) {
    const instance = ref.deref();
    if (!instance) {
      liveDeciderInstances.delete(ref);
      continue;
    }
    instance.invalidate(userIds);
  }
}

/**
 * Решающие вне задачи (#433): единственный сервис, который знает, кто держит
 * шаг. Движок получает факты и вакансии, видимость — `taskIdsFor`, чат/файлы
 * — `isDeciderNow`, наблюдатель — `insertObserverIfAbsent`.
 *
 * Внутри НЕ вызывается `visibleTasksWhere`: видимость зависит от этого
 * сервиса, обратная зависимость дала бы цикл. Гейты секретных проектов и
 * конфиденциальных задач — в `TaskDeciderRecipients` (общие с уведомлениями).
 */
@Injectable()
export class TaskDeciders {
  private readonly cache = new Map<string, { expiresAt: number; ids: string[] }>();
  /** Single-flight карта параллельных вычислений `taskIdsFor` (PERF-04: 5 колонок канбана → 1 расчёт). */
  private readonly inFlight = new Map<string, Promise<string[]>>();
  /** Общий кэш задач-кандидатов и его single-flight на 3 с для всех 170 сотрудников (PERF-04). */
  private candidatesCache: { key: string; expiresAt: number; rows: DeciderTaskRow[] } | null = null;
  private candidatesInFlight = new Map<string, Promise<DeciderTaskRow[]>>();
  /** Эпоха инвалидации кэша: не даёт протухшему параллельному расчёту перезаписать свежий кэш (#1616). */
  private cacheEpoch = 0;

  /** Реестр атрибутов — лениво (ModuleRef): разрывает цикл инстанцирования
   *  TasksPortsModule ↔ CustomFieldsPortsModule (реестр читает ссылки задач
   *  через TASK_REF_READER, решающие — атрибуты через реестр). */
  private get customFields(): CustomFieldRegistry {
    return this.moduleRef.get(CUSTOM_FIELD_REGISTRY, { strict: false });
  }

  constructor(
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(WORKFLOW_RULES_READER) private readonly rules: WorkflowRulesReader,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    private readonly recipients: TaskDeciderRecipients,
    private readonly repository: TaskDecidersRepository,
  ) {
    liveDeciderInstances.add(new WeakRef(this));
  }

  /** Сброс кэша решающих и списка кандидатов (точечно по userIds или полностью, #1616). */
  invalidate(userIds?: readonly string[]): void {
    this.cacheEpoch += 1;
    this.candidatesCache = null;
    this.candidatesInFlight.clear();
    if (userIds && userIds.length > 0) {
      for (const userId of userIds) {
        this.cache.delete(userId);
        this.inFlight.delete(userId);
      }
    } else {
      this.cache.clear();
      this.inFlight.clear();
    }
  }

  /** Факты актора и вакансии переходов текущей стадии. `undefined` — у
   *  маршрута нет `decider_in`: движку нечего считать, лишних запросов нет. */
  async contextFor(
    tx: TransactionClient | undefined,
    task: DeciderTaskRow,
    actorId: string,
  ): Promise<DeciderTaskContext | undefined> {
    const transitions = await this.relevantTransitions(task);
    if (transitions.length === 0) return undefined;

    const sources = transitions.flatMap((transition) => transition.sources);
    const { needFields, needManagers, needProjectRoles, projectTypeRoleFieldIds } =
      deciderSourceNeeds(transitions);
    const [managers, definitions, roles, heldTypeRoles] = await Promise.all([
      needManagers
        ? this.org.managersOf([task.creatorId, task.assigneeId], tx)
        : Promise.resolve(new Map<string, string>()),
      needFields ? this.customFields.definitions({}, tx) : Promise.resolve([]),
      needProjectRoles && task.projectId
        ? this.projects.rolesIn(actorId, [task.projectId], tx)
        : Promise.resolve<Record<string, ProjectRole[]>>({}),
      task.projectId && projectTypeRoleFieldIds.length > 0
        ? this.heldProjectTypeRoles(actorId, task.projectId, projectTypeRoleFieldIds, tx)
        : Promise.resolve(new Set<string>()),
    ]);
    const userFieldIds = userFieldIdsOf(definitions);
    const facts = buildDeciderFacts({
      actorId,
      task,
      sources,
      managers,
      roles,
      projectTypeRoleFieldIds: heldTypeRoles,
      userFieldIds,
      needFields,
    });

    return {
      facts,
      vacantTransitionIds: await this.vacantTransitions(
        tx,
        task,
        transitions,
        managers,
        userFieldIds,
      ),
    };
  }

  /** Id задач, где актор — решающий action-кнопки текущего статуса (single-flight + ленивые источники, PERF-04). */
  async taskIdsFor(actorId: string): Promise<string[]> {
    const cached = this.cache.get(actorId);
    if (cached && cached.expiresAt > Date.now()) return cached.ids;
    const pending = this.inFlight.get(actorId);
    if (pending) return pending;

    const promise = this.computeTaskIdsFor(actorId).finally(() => {
      this.inFlight.delete(actorId);
    });
    this.inFlight.set(actorId, promise);
    return promise;
  }

  /** Основной расчёт задач, где актор — решающий текущего статуса (вызывается через single-flight). */
  private async computeTaskIdsFor(actorId: string): Promise<string[]> {
    const startEpoch = this.cacheEpoch;
    const transitions = (await this.rules.deciderTransitions('task')).filter(
      (transition) => transition.intent === 'action',
    );
    if (transitions.length === 0) return this.remember(actorId, [], startEpoch);

    const byWorkflow = new Map<string, WorkflowDeciderTransition[]>();
    for (const transition of transitions) {
      const list = byWorkflow.get(transition.workflowId) ?? [];
      list.push(transition);
      byWorkflow.set(transition.workflowId, list);
    }
    const { needFields, needManagers, needProjectRoles, projectTypeRoleFieldIds } =
      deciderSourceNeeds(transitions);
    const catchAll = transitions.some((transition) => transition.fromStageId === null);
    const stageIds = [
      ...new Set(transitions.map((t) => t.fromStageId).filter((id): id is string => id !== null)),
    ];

    const tasks = await this.loadCandidates([...byWorkflow.keys()], stageIds, catchAll, needFields);
    if (tasks.length === 0) return this.remember(actorId, [], startEpoch);

    const projectIds =
      needProjectRoles || projectTypeRoleFieldIds.length > 0
        ? [
            ...new Set(
              tasks.map((task) => task.projectId).filter((id): id is string => id !== null),
            ),
          ]
        : [];
    const [managers, definitions, roles] = await Promise.all([
      needManagers
        ? this.org.managersOf([
            ...new Set(tasks.flatMap((task) => [task.creatorId, task.assigneeId])),
          ])
        : Promise.resolve(new Map<string, string>()),
      needFields ? this.customFields.definitions({}) : Promise.resolve([]),
      needProjectRoles && projectIds.length > 0
        ? this.projects.rolesIn(actorId, projectIds)
        : Promise.resolve<Record<string, ProjectRole[]>>({}),
    ]);
    const typeRolesByProject = new Map<string, Set<string>>();
    if (projectTypeRoleFieldIds.length > 0 && projectIds.length > 0) {
      await Promise.all(
        projectIds.map(async (projectId) => {
          typeRolesByProject.set(
            projectId,
            await this.heldProjectTypeRoles(actorId, projectId, projectTypeRoleFieldIds),
          );
        }),
      );
    }
    const userFieldIds = userFieldIdsOf(definitions);

    const result: string[] = [];
    for (const task of tasks) {
      const transitionsOfTask = (byWorkflow.get(task.workflowId) ?? []).filter((transition) =>
        applicable(transition, task.stageId, task.systemState),
      );
      if (transitionsOfTask.length === 0) continue;
      const facts = buildDeciderFacts({
        actorId,
        task,
        sources: transitionsOfTask.flatMap((t) => t.sources),
        managers,
        roles,
        projectTypeRoleFieldIds: task.projectId
          ? typeRolesByProject.get(task.projectId)
          : undefined,
        userFieldIds,
        needFields,
      });
      if (
        transitionsOfTask.some((transition) =>
          transition.sources.some((source) => matchesDecider(source, facts)),
        )
      ) {
        result.push(task.id);
      }
    }
    return this.remember(actorId, result, startEpoch);
  }

  /** Общий короткий кэш + single-flight загрузки задач-кандидатов для всех сотрудников (PERF-04). */
  private async loadCandidates(
    workflowIds: readonly string[],
    stageIds: readonly string[],
    catchAll: boolean,
    includeCustomFields: boolean,
  ): Promise<DeciderTaskRow[]> {
    const key = `${[...workflowIds].sort().join(',')}|${[...stageIds].sort().join(',')}|${catchAll ? 1 : 0}|${includeCustomFields ? 1 : 0}`;
    if (this.candidatesCache?.key === key && this.candidatesCache.expiresAt > Date.now()) {
      return this.candidatesCache.rows;
    }
    const pending = this.candidatesInFlight.get(key);
    if (pending) return pending;
    const startEpoch = this.cacheEpoch;
    const promise = this.repository
      .findCandidates(workflowIds, stageIds, catchAll, includeCustomFields)
      .then((rows) => {
        if (this.cacheEpoch === startEpoch) {
          this.candidatesCache = { key, expiresAt: Date.now() + CANDIDATES_TTL_MS, rows };
        }
        return rows;
      })
      .finally(() => this.candidatesInFlight.delete(key));
    this.candidatesInFlight.set(key, promise);
    return promise;
  }

  /** Именованные роли типа проекта (`fieldId`), которые сейчас держит актор (#38 п.13). */
  private async heldProjectTypeRoles(
    actorId: string,
    projectId: string,
    fieldIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Set<string>> {
    const held = new Set<string>();
    if (!this.projects.resolveTypeRoleUserId) return held;
    await Promise.all(
      fieldIds.map(async (fieldId) => {
        const userId = await this.projects.resolveTypeRoleUserId!(projectId, fieldId, tx);
        if (userId === actorId) held.add(fieldId);
      }),
    );
    return held;
  }

  /** Адресаты «Ждёт вашего решения» — делегирует общему сервису гейтов. */
  idsForStage(
    tx: TransactionClient,
    task: DeciderTaskRow,
    stage: { id: string; systemState: string },
  ): Promise<string[]> {
    return this.recipients.idsForStage(tx, task, stage);
  }

  /** Живые и видящие задачу решающие для списка источников `decider_in` (#438). */
  idsForSources(
    tx: TransactionClient,
    task: DeciderTaskRow,
    sources: readonly DeciderSource[],
  ): Promise<string[]> {
    return this.recipients.idsForSources(tx, task, sources);
  }

  /** Решающий ли актор и вправе ли он читать задачу (#433): источник совпал,
   *  задача не конфиденциальная и не из скрытого секретного проекта (либо он
   *  участник). Чат и вложения спрашивают именно это. */
  async isDeciderNow(
    tx: TransactionClient | undefined,
    task: DeciderTaskRow,
    actorId: string,
  ): Promise<boolean> {
    const transitions = await this.relevantTransitions(task);
    if (transitions.length === 0) return false;
    const context = await this.contextFor(tx, task, actorId);
    if (!context) return false;
    const matches = transitions.some((transition) =>
      transition.sources.some((source) => matchesDecider(source, context.facts)),
    );
    return matches && (await this.recipients.visibleReader(tx, task, actorId));
  }

  /** Наблюдатель без звука после решения (#433, Р12): только вставка, без
   *  перезаписи роли (coexecutor не должен стать observer). */
  async insertObserverIfAbsent(
    tx: TransactionClient,
    task: Pick<DeciderTaskRow, 'id' | 'creatorId' | 'assigneeId'>,
    actorId: string,
  ): Promise<boolean> {
    if (actorId === task.creatorId || actorId === task.assigneeId) return false;
    if (await this.repository.findParticipant(tx, task.id, actorId)) return false;
    await this.repository.insertObserver(tx, task.id, actorId);
    return true;
  }

  private remember(actorId: string, ids: string[], startEpoch: number): string[] {
    if (this.cacheEpoch !== startEpoch) return ids;
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const now = Date.now();
      for (const [k, entry] of this.cache) {
        if (entry.expiresAt <= now) this.cache.delete(k);
      }
      if (this.cache.size >= MAX_CACHE_ENTRIES) this.cache.clear();
    }
    this.cache.set(actorId, { expiresAt: Date.now() + CACHE_TTL_MS, ids });
    return ids;
  }

  private async relevantTransitions(task: DeciderTaskRow): Promise<WorkflowDeciderTransition[]> {
    return (await this.rules.deciderTransitions('task')).filter(
      (transition) =>
        transition.workflowId === task.workflowId &&
        transition.intent === 'action' &&
        applicable(transition, task.stageId, task.systemState),
    );
  }

  /** Вакансия (#433, Р9): переход, у которого НИ ОДИН источник не резолвится
   *  в живого человека. Не путать с «актор не совпал». */
  private async vacantTransitions(
    tx: TransactionClient | undefined,
    task: DeciderTaskRow,
    transitions: readonly WorkflowDeciderTransition[],
    managers: Map<string, string>,
    userFieldIds: ReadonlySet<string>,
  ): Promise<ReadonlySet<string>> {
    const vacant = new Set<string>();
    for (const transition of transitions) {
      let hasAnyone = false;
      for (const source of transition.sources) {
        const ids = await this.recipients.resolveIds(tx, task, source, managers, userFieldIds);
        if (ids.length > 0) {
          hasAnyone = true;
          break;
        }
      }
      if (!hasAnyone) vacant.add(transition.transitionId);
    }
    return vacant;
  }
}
