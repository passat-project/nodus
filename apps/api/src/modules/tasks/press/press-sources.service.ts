import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  customFieldIdOfKey,
  type PressConfig,
  type PressSource,
  type WorkflowActorRole,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  PROJECT_CHAT_READER,
  PROJECT_READER,
  type ProjectChatReader,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import { audienceIds } from '../access/task-access.js';
import { TasksRepository } from '../tasks/tasks.repository.js';

type PressTask = Awaited<ReturnType<TasksRepository['findWithParticipants']>>;

/**
 * Источники «кто жмёт» (#434) → снимок участников раунда. Источник — тот же
 * закрытый union, что у условий маршрута; резолвим на старте и сохраняем в
 * press_entries. Точечные изменения состава задачи добавляют/снимают
 * участников через PressRoundsService, не пересобирая весь снимок (#965).
 *
 * Задача и её роли читаются репозиторием задач; оргструктура и профили — core-
 * портами (I3), атрибуты — реестром. «Все сотрудники» на конфиденциальной
 * задаче не разворачивается: снимок всего штата раскрыл бы карточку.
 */
@Injectable()
export class PressSourcesService {
  private readonly logger = new Logger(PressSourcesService.name);

  constructor(
    private readonly tasks: TasksRepository,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(PROJECT_CHAT_READER) private readonly projectChat: ProjectChatReader,
  ) {}

  /** Участники раунда в порядке источников; дубликаты — по первому вхождению. */
  async resolve(
    tx: TransactionClient,
    taskId: string,
    config: PressConfig,
  ): Promise<{ userId: string; order: number }[]> {
    const task = await this.tasks.findWithParticipants(taskId, tx);
    const ordered: string[] = [];
    for (const source of config.sources) {
      const ids = await this.sourceIds(tx, task, source);
      for (const id of ids) if (!ordered.includes(id)) ordered.push(id);
    }
    const visible = await this.visibleOnly(tx, task, ordered);
    // Автор не участвует «по умолчанию», но явное добавление соисполнителем
    // сильнее настройки: иначе постановщик, которого сознательно включили
    // в сбор, молча исчезал (#965).
    const creatorIsCoexecutor = task.participants.some(
      (participant) => participant.userId === task.creatorId && participant.role === 'coexecutor',
    );
    const filtered =
      config.excludeAuthor && !creatorIsCoexecutor
        ? visible.filter((id) => id !== task.creatorId)
        : visible;
    return filtered.map((userId, order) => ({ userId, order }));
  }

  /** Явные источники не должны притягивать людей, которые не видят задачу:
   *  секретный проект — только участники проекта, конфиденциальная задача —
   *  только её роли. Иначе push «Вам нужно сдать» раскрывает название и
   *  создаёт вечный кворум из тех, кто карточку открыть не может. */
  private async visibleOnly(
    tx: TransactionClient,
    task: PressTask,
    ids: string[],
  ): Promise<string[]> {
    if (ids.length === 0) return ids;
    const taskRoles = new Set(audienceIds(task));
    let allowed = ids;
    // Конфиденциальная задача (#461): только её роли — и на проекте, и без.
    if (task.confidential) {
      allowed = allowed.filter((id) => taskRoles.has(id));
    }
    if (task.projectId && (await this.projects.visibilityOf(task.projectId)) === 'secret') {
      // Секретный проект: только реальные участники проекта. Роли задачи
      // сами по себе не дают видимости после open→secret — бывшие участники
      // не должны получить push и вечный кворум (#434, security).
      const roster = await this.projectChat.roster(task.projectId);
      const members = new Set(roster?.memberIds ?? []);
      allowed = allowed.filter((id) => members.has(id));
    }
    if (allowed.length !== ids.length) {
      this.logger.warn(
        `Сбор: ${ids.length - allowed.length} участников вне видимости задачи ${task.id} пропущены`,
      );
    }
    return allowed;
  }

  private async sourceIds(
    tx: TransactionClient,
    task: PressTask,
    source: PressSource,
  ): Promise<string[]> {
    switch (source.kind) {
      case 'coexecutors':
        return this.roleIds(task, ['coexecutor']);
      case 'assignee_and_coexecutors':
        return [task.assigneeId, ...this.roleIds(task, ['coexecutor'])];
      case 'role':
        return this.roleIds(task, source.roles);
      case 'employees':
        return this.activeInOrder(source.userIds, tx);
      case 'field':
        return this.fieldIds(tx, task, source.field);
      case 'all_employees': {
        // «Все сотрудники» — весь штат; видимость режет `visibleOnly`:
        // конфиденциальная задача — только её роли, секретный проект — только
        // участники проекта, открытый проект — весь штат (Б4, 16.11.2026).
        return this.users.listActiveIds(tx);
      }
    }
  }

  private roleIds(task: PressTask, roles: readonly WorkflowActorRole[]): string[] {
    const ids: string[] = [];
    if (roles.includes('creator')) ids.push(task.creatorId);
    if (roles.includes('assignee')) ids.push(task.assigneeId);
    for (const participant of task.participants) {
      if (roles.includes(participant.role as WorkflowActorRole)) ids.push(participant.userId);
    }
    return ids;
  }

  /** Действующие из списка с сохранением порядка источника (порядок «по
   *  очереди» задаёт настройщик, а не порядок строк в БД). */
  private async activeInOrder(ids: readonly string[], tx: TransactionClient): Promise<string[]> {
    const active = new Set(await this.users.filterActiveUserIds([...ids], tx));
    return ids.filter((id) => active.has(id));
  }

  private async fieldIds(
    tx: TransactionClient,
    task: PressTask,
    fieldKey: string,
  ): Promise<string[]> {
    const fieldId = customFieldIdOfKey(fieldKey);
    if (fieldId === null) return [];
    const definitions = await this.customFields.definitions(
      { target: { kind: 'process_type', id: task.typeId } },
      tx,
    );
    const definition = definitions.find((item) => item.id === fieldId);
    if (!definition || (definition.type !== 'user' && definition.type !== 'users')) return [];
    const raw = (task.customFields as Record<string, unknown>)[fieldId];
    const ids =
      definition.type === 'user'
        ? typeof raw === 'string'
          ? [raw]
          : []
        : Array.isArray(raw)
          ? raw.filter((value): value is string => typeof value === 'string')
          : [];
    return this.activeInOrder(ids, tx);
  }
}
