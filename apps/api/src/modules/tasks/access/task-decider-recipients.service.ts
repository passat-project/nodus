import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  customFieldIdOfKey,
  isFinalState,
  type DeciderSource,
  type ProjectRole,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../../core/ports/org-structure.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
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
import { TaskDecidersRepository } from './task-deciders.repository.js';
import { userIdsOf, type DeciderTaskRow } from './task-decider-facts.js';

const PROJECT_ROLES: readonly ProjectRole[] = ['manager', 'assistant', 'participant', 'observer'];

/**
 * Адресаты и видимость решающих (#433): «кого ждёт новый статус» и «вправе
 * ли решающий читать задачу». Гейты секретных проектов и конфиденциальных
 * задач продублированы здесь явно — иначе уведомление/чат/файл раскроют
 * задачу, которую список скрывает.
 */
@Injectable()
export class TaskDeciderRecipients {
  constructor(
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(WORKFLOW_RULES_READER) private readonly rules: WorkflowRulesReader,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    private readonly repository: TaskDecidersRepository,
  ) {}

  /** Реестр атрибутов разрешается ЛЕНИВО (ModuleRef): конструкторский цикл
   *  TasksPortsModule ↔ CustomFieldsPortsModule (реестр читает ссылки задач
   *  через TASK_REF_READER, решающие — атрибуты через реестр) иначе не
   *  разорвать на уровне модулей. */
  private get customFields(): CustomFieldRegistry {
    return this.moduleRef.get(CUSTOM_FIELD_REGISTRY, { strict: false });
  }

  /** Кого ждёт новый статус: только живые и только видящие задачу. */
  async idsForStage(
    tx: TransactionClient | undefined,
    task: DeciderTaskRow,
    stage: { id: string; systemState: string },
  ): Promise<string[]> {
    const transitions = (await this.rules.deciderTransitions('task')).filter(
      (transition) =>
        transition.workflowId === task.workflowId &&
        // «Ждёт вашего решения» — про вход в новый статус: решающий действия
        // ждёт нажатия, а не статуса (видимость — TaskDeciders.taskIdsFor).
        transition.kind === 'transition' &&
        transition.intent === 'action' &&
        applicable(transition, stage.id, stage.systemState),
    );
    if (transitions.length === 0) return [];

    const managers = await this.org.managersOf([task.creatorId, task.assigneeId], tx);
    const definitions = await this.customFields.definitions({}, tx);
    const userFieldIds = new Set(
      definitions
        .filter((definition) => definition.type === 'user')
        .map((definition) => definition.id),
    );
    const ids = new Set<string>();
    for (const transition of transitions) {
      for (const source of transition.sources) {
        for (const id of await this.resolveIds(tx, task, source, managers, userFieldIds)) {
          ids.add(id);
        }
      }
    }
    const alive = await this.profiles.filterActiveUserIds([...ids], tx);
    return this.filterVisibleRecipients(tx, task, alive);
  }

  /** Живые и видящие задачу решающие для заданного списка источников (#438):
   *  используется движком `awaitingOf` для проекции `task_action_holders`. */
  async idsForSources(
    tx: TransactionClient | undefined,
    task: DeciderTaskRow,
    sources: readonly DeciderSource[],
  ): Promise<string[]> {
    if (sources.length === 0) return [];
    const managers = await this.org.managersOf([task.creatorId, task.assigneeId], tx);
    const definitions = await this.customFields.definitions({}, tx);
    const userFieldIds = new Set(
      definitions
        .filter((definition) => definition.type === 'user')
        .map((definition) => definition.id),
    );
    const ids = new Set<string>();
    for (const source of sources) {
      for (const id of await this.resolveIds(tx, task, source, managers, userFieldIds)) {
        ids.add(id);
      }
    }
    const alive = await this.profiles.filterActiveUserIds([...ids], tx);
    return this.filterVisibleRecipients(tx, task, alive);
  }

  /** Источник → id живых сотрудников. Пустой список = источник вакантен. */
  async resolveIds(
    tx: TransactionClient | undefined,
    task: DeciderTaskRow,
    source: DeciderSource,
    managers: Map<string, string>,
    userFieldIds: ReadonlySet<string>,
  ): Promise<string[]> {
    switch (source.kind) {
      case 'manager_of': {
        const managerId = managers.get(source.of === 'creator' ? task.creatorId : task.assigneeId);
        return managerId ? [managerId] : [];
      }
      case 'employees':
        return this.profiles.filterActiveUserIds(source.userIds, tx);
      case 'field': {
        const fieldId = customFieldIdOfKey(source.field);
        // Не user-поле источником решающего не является; автор и ответственный
        // исключаются (паритет с matchesDecider в @nodus/contracts, #1616).
        if (!fieldId || !userFieldIds.has(fieldId)) return [];
        const candidates = userIdsOf(task.customFields[fieldId]).filter(
          (id) => id !== task.creatorId && id !== task.assigneeId,
        );
        return this.profiles.filterActiveUserIds(candidates, tx);
      }
      case 'project_role': {
        if (!task.projectId) return [];
        const ids = await this.projects.usersWithRoles(task.projectId, [source.role], tx);
        // Уволенный участник не держит ожидание (вакансия = «никого живого»).
        return this.profiles.filterActiveUserIds(ids, tx);
      }
      case 'project_type_role': {
        if (!task.projectId) return [];
        const userId = await this.projects.resolveTypeRoleUserId?.(
          task.projectId,
          source.fieldId,
          tx,
        );
        return userId ? this.profiles.filterActiveUserIds([userId], tx) : [];
      }
    }
  }

  /** Видимость задачи для читателя-решающего: конфиденциальная — только
   *  участники; секретный проект — дополнительно проверяется членство в проекте
   *  конъюнктивно (AND, W3-07), без раннего возврата. */
  async visibleReader(
    tx: TransactionClient | undefined,
    task: DeciderTaskRow,
    userId: string,
  ): Promise<boolean> {
    if (task.confidential) {
      const isDirect =
        userId === task.creatorId ||
        userId === task.assigneeId ||
        (await this.repository.participantIds(task.id, tx)).includes(userId);
      if (!isDirect) return false;
    }
    if (!task.projectId) return true;
    // Передаём `tx`, чтобы видеть незакоммиченный секретный проект (схема работ); fail-closed при null (#1616).
    const visibility = await this.projects.visibilityOf(task.projectId, tx);
    if (visibility === 'open') return true;
    if (visibility !== 'secret') return false;
    const roles = await this.projects.rolesIn(userId, [task.projectId], tx);
    return Object.keys(roles).length > 0;
  }

  /** Адресаты уведомлений — те же гейты, что у видимости (AND для confidential и секретного проекта, W3-07). */
  private async filterVisibleRecipients(
    tx: TransactionClient | undefined,
    task: DeciderTaskRow,
    ids: readonly string[],
  ): Promise<string[]> {
    if (ids.length === 0) return [];
    let filtered = [...ids];
    if (task.confidential) {
      const allowed = new Set([
        task.creatorId,
        task.assigneeId,
        ...(await this.repository.participantIds(task.id, tx)),
      ]);
      filtered = filtered.filter((id) => allowed.has(id));
      if (filtered.length === 0) return [];
    }
    if (!task.projectId) return filtered;
    // Передаём `tx` + fail-closed: незакоммиченный или недоступный проект не пропускает внешних решающих (#1616).
    const visibility = await this.projects.visibilityOf(task.projectId, tx);
    if (visibility === 'open') return filtered;
    if (visibility !== 'secret') return [];
    const allowed = new Set(await this.projects.usersWithRoles(task.projectId, PROJECT_ROLES, tx));
    return filtered.filter((id) => allowed.has(id));
  }
}

/** Кнопка актуальна для стадии: «из любого» — кроме self-loop и перехода
 *  между двумя «Итогами» (правило движка, transition-rules.ts). У действия
 *  цели нет: «в любом статусе» — во всех, кроме завершённых и отменённых
 *  (как `actionOptions`, решение 16.11), явная стадия — только своя. */
export function applicable(
  transition: WorkflowDeciderTransition,
  stageId: string,
  systemState: string,
): boolean {
  if (transition.fromStageId !== null && transition.fromStageId !== stageId) return false;
  if (transition.kind === 'action') {
    return transition.fromStageId !== null || !isFinalState(systemState);
  }
  if (transition.toStageId === stageId) return false;
  if (
    transition.fromStageId === null &&
    systemState === 'closed' &&
    transition.toStageSystemState === 'closed'
  ) {
    return false;
  }
  return true;
}
