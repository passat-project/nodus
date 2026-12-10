import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  PROJECT_EVENTS,
  customFieldIdOfKey,
  type CustomFieldValue,
  type ProjectCompositionInput,
  type StepPeople,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type {
  StepExecutor,
  StepFieldValues,
  WorkflowStepTarget,
} from '../../../core/ports/workflow-step-target.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { projectAudience } from '../project-audience.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectParticipantsRepository } from '../project-participants.repository.js';
import { assertNoDeadlinePriority, assertStepCellsWritable } from '../project-structure.values.js';
import { ProjectValuesWriter } from '../project-values.writer.js';
import { ProjectCompositionService } from '../project-composition.service.js';
import { ProjectRoleResolverService } from '../roles/project-role-resolver.service.js';
import { ProjectsRepository } from '../projects.repository.js';

/**
 * Цели шагов кнопок для проекта и папки дерева (#634, ADR-0037 п.6): движок
 * шагов меняет записи через порт `WorkflowStepTarget`, не зная таблиц
 * владельца (I3). Реализации находит `WorkflowStepTargetRegistry` по
 * `static readonly stepRecordKind` (тот же приём, что адаптер маршрута по
 * `workflowCategory`).
 *
 * Шаг пишет ОТ ИМЕНИ СИСТЕМЫ: права нажавшего на запись не проверяются, но
 * правила данных действуют — атрибут не у типа проекта/вида папки,
 * неактивный сотрудник и формульная ячейка отвергаются `DomainException`
 * реестра (нажатие откатывается целиком). Значения пишет штатный писатель:
 * замок строки (папки — структуры), слияние по ключам и события хоста — как
 * у обычной правки.
 */
@Injectable()
export class ProjectStepTarget implements WorkflowStepTarget {
  static readonly stepRecordKind = 'project' as const;
  readonly recordKind = 'project' as const;

  constructor(
    private readonly writer: ProjectValuesWriter,
    @Inject(FORMULA_CELLS) private readonly formulaCells: Pick<FormulaCells, 'lockedFieldIds'>,
    @Optional() private readonly projects?: ProjectsRepository,
    @Optional() private readonly participants?: ProjectParticipantsRepository,
    @Optional() @Inject(USER_PROFILE_READER) private readonly profiles?: UserProfileReader,
    @Optional() private readonly eventBus?: EventBus,
    @Optional() private readonly composition?: ProjectCompositionService,
    @Optional() private readonly roleResolver?: ProjectRoleResolverService,
  ) {}

  /** Шаг каталога «Создать папки по дереву» (#468 п.7): атомарно создаёт папки состава. */
  async createFoldersFromTree(
    tx: TransactionClient,
    projectId: string,
    composition: ProjectCompositionInput,
    actor: { id: string; permissions: readonly string[] },
  ): Promise<string[]> {
    if (!this.composition) return [];
    const res = await this.composition.applyCompositionInTx(tx, actor, projectId, composition, {
      includeRootAlways: true,
    });
    return res.createdNodes.map((n) => n.id);
  }

  /** Люди источника в контексте проекта (#856): конкретные активные сотрудники,
   *  роль проекта (`project_role` и `role`), либо атрибут-сотрудник проекта (`cf.<uuid>`). */
  async resolvePeople(
    tx: TransactionClient,
    recordId: string,
    source: StepPeople,
  ): Promise<string[]> {
    const filterActive = (ids: readonly string[]) => filterActivePeople(this.profiles, ids, tx);

    switch (source.kind) {
      case 'users':
        return filterActive(source.userIds);
      case 'field': {
        const project = this.projects ? await this.projects.findById(recordId, tx) : null;
        return filterActive(extractUserFieldIds(project?.customFields, source.field));
      }
      case 'project_role':
        return this.resolveProjectRoles(tx, recordId, [source.role], filterActive);
      case 'project_type_role': {
        const userId = await this.roleResolver?.resolveRoleUserId(recordId, source.fieldId, tx);
        return userId ? filterActive([userId]) : [];
      }
      case 'role':
        return this.resolveProjectRoles(tx, recordId, source.roles, filterActive);
      default:
        return [];
    }
  }

  /** Сбор участников проекта по ролям (`manager`, `assistant`, `participant`, `observer`). */
  private async resolveProjectRoles(
    tx: TransactionClient,
    projectId: string,
    roles: readonly string[],
    filterActive: (ids: readonly string[]) => Promise<string[]>,
  ): Promise<string[]> {
    if (!this.projects || !this.participants) return [];
    const project = await this.projects.findById(projectId, tx);
    if (!project) return [];
    const rows = await this.participants.rowsOfProject(projectId, tx);
    const ids: string[] = [];
    for (const role of roles) {
      if (role === 'manager') {
        ids.push(project.managerId);
      } else if (role === 'assistant') {
        ids.push(...rows.filter((r) => r.source === 'assistant').map((r) => r.userId));
      } else if (role === 'observer') {
        ids.push(...rows.filter((r) => r.source === 'observer').map((r) => r.userId));
      } else if (role === 'participant') {
        ids.push(
          ...rows.filter((r) => r.source === 'member' || r.source === 'task').map((r) => r.userId),
        );
      }
    }
    return filterActive(ids);
  }

  async writeFields(
    tx: TransactionClient,
    recordId: string,
    values: StepFieldValues,
    by: StepExecutor,
  ): Promise<void> {
    // Срока задачи и приоритета у проекта нет: шаг с таким полем — ошибка настройки.
    assertNoDeadlinePriority(values, 'Project');
    const customFields = values.customFields ?? {};
    const hasCustom = Object.keys(customFields).length > 0;
    const hasEndDate = values.system?.endDate !== undefined;
    if (!hasEndDate && !hasCustom) return;
    // Архивный проект заморожен для любых шагов (`endDate` и `customFields`, #856).
    let current = null;
    if (this.projects) {
      await this.writer.lockProject(tx, recordId);
      current =
        typeof this.projects.findById === 'function'
          ? await this.projects.findById(recordId, tx)
          : null;
      if (current?.archivedAt) {
        throw new DomainException(
          ErrorCode.PROJECT_ARCHIVED,
          'Archived project cannot be modified',
          { projectId: recordId },
        );
      }
    }
    if (hasEndDate && this.projects) {
      const endsAt = values.system!.endDate === null ? null : new Date(values.system!.endDate!);
      await this.projects.update(tx, recordId, { endsAt });
      if (this.eventBus && current) {
        const audience = this.participants
          ? await projectAudience(this.participants, current, tx)
          : undefined;
        await this.eventBus.emit(
          tx,
          PROJECT_EVENTS.UPDATED,
          {
            projectId: recordId,
            fields: ['endDate'],
            ...(audience ? { audience } : {}),
          },
          { actorId: by.actorId, aggregateType: 'project', aggregateId: recordId },
        );
      }
    }
    if (!hasCustom) return;
    // Формульная ячейка руками не пишется (#632/#660): шаг пишет от имени
    // системы, но результат формулы ему не принадлежит — 422, как у PATCH.
    await assertStepCellsWritable(
      this.formulaCells,
      tx,
      'project',
      recordId,
      Object.keys(customFields),
    );
    const trustedSet = new Set(values.trustedFieldIds ?? []);
    for (const [fieldId, value] of Object.entries(customFields)) {
      await this.writer.writeProject(
        tx,
        by.actorId,
        recordId,
        fieldId,
        value as CustomFieldValue | null,
        { trusted: trustedSet.has(fieldId) },
      );
    }
  }
}

/** Папка дерева проекта: те же значения атрибутов, место — вид папки. */
@Injectable()
export class NodeStepTarget implements WorkflowStepTarget {
  static readonly stepRecordKind = 'node' as const;
  readonly recordKind = 'node' as const;

  constructor(
    private readonly writer: ProjectValuesWriter,
    private readonly nodes: ProjectNodesRepository,
    @Inject(FORMULA_CELLS) private readonly formulaCells: Pick<FormulaCells, 'lockedFieldIds'>,
    @Optional() private readonly projects?: ProjectsRepository,
    @Optional() private readonly participants?: ProjectParticipantsRepository,
    @Optional() @Inject(USER_PROFILE_READER) private readonly profiles?: UserProfileReader,
    @Optional() private readonly eventBus?: EventBus,
    @Optional() private readonly roleResolver?: ProjectRoleResolverService,
  ) {}

  /** Люди источника в контексте папки (#865): конкретные активные сотрудники,
   *  роль в проекте папки или атрибут-сотрудник папки (`cf.<uuid>`). Ролей задачи
   *  (`creator`/`assignee`) у папки нет → `[]`. */
  async resolvePeople(
    tx: TransactionClient,
    recordId: string,
    source: StepPeople,
  ): Promise<string[]> {
    const filterActive = (ids: readonly string[]) => filterActivePeople(this.profiles, ids, tx);

    switch (source.kind) {
      case 'users':
        return filterActive(source.userIds);
      case 'field': {
        const node = await this.nodes.findById(recordId, tx);
        return filterActive(extractUserFieldIds(node?.customFields, source.field));
      }
      case 'project_role': {
        const node = await this.nodes.findById(recordId, tx);
        if (!node || !this.projects || !this.participants) return [];
        const project = await this.projects.findById(node.projectId, tx);
        if (!project) return [];
        if (source.role === 'manager') return filterActive([project.managerId]);
        const rows = await this.participants.rowsOfProject(node.projectId, tx);
        return filterActive(collectRoleUserIds(rows, source.role));
      }
      case 'project_type_role': {
        const node = await this.nodes.findById(recordId, tx);
        if (!node) return [];
        const userId = await this.roleResolver?.resolveRoleUserId(
          node.projectId,
          source.fieldId,
          tx,
        );
        return userId ? filterActive([userId]) : [];
      }
      default:
        return [];
    }
  }

  async writeFields(
    tx: TransactionClient,
    recordId: string,
    values: StepFieldValues,
    by: StepExecutor,
  ): Promise<void> {
    assertNoDeadlinePriority(values, 'Folder');
    const customFields = values.customFields ?? {};
    if (Object.keys(customFields).length === 0) return;
    // Писатель папки адресуется парой «проект + узел»: проект читаем по
    // узлу, отсутствующий узел — нечего писать (как `writeNode` → false).
    const node = await this.nodes.findById(recordId, tx);
    if (!node) return;
    // Заморозка архивного проекта распространяется на все его папки (#856).
    if (this.projects) {
      await this.writer.lockProject(tx, node.projectId);
      const parent =
        typeof this.projects.findById === 'function'
          ? await this.projects.findById(node.projectId, tx)
          : null;
      if (parent?.archivedAt) {
        throw new DomainException(
          ErrorCode.PROJECT_ARCHIVED,
          'Archived project cannot be modified',
          { projectId: node.projectId },
        );
      }
    }
    await assertStepCellsWritable(
      this.formulaCells,
      tx,
      'node',
      recordId,
      Object.keys(customFields),
    );
    const trustedSet = new Set(values.trustedFieldIds ?? []);
    for (const [fieldId, value] of Object.entries(customFields)) {
      // `includeActor: false`: актор автоматизации/шага не добавляется в WS-аудиторию папки.
      await this.writer.writeNode(
        tx,
        by.actorId,
        node.projectId,
        recordId,
        fieldId,
        value as CustomFieldValue | null,
        { includeActor: false, trusted: trustedSet.has(fieldId) },
      );
    }
  }
}

/** Отбирает уникальные активные идентификаторы сотрудников через профиль-порт. */
async function filterActivePeople(
  profiles: UserProfileReader | undefined,
  ids: readonly string[],
  tx: TransactionClient,
): Promise<string[]> {
  const unique = [...new Set(ids.filter((id) => typeof id === 'string' && id.length > 0))];
  if (unique.length === 0) return [];
  return profiles ? profiles.filterActiveUserIds(unique, tx) : unique;
}

/** Извлекает UUID сотрудников из значения кастомного поля `cf.<uuid>`. */
function extractUserFieldIds(customFields: unknown, fieldKey: string): string[] {
  const fieldId = customFieldIdOfKey(fieldKey);
  if (!fieldId || !customFields || typeof customFields !== 'object') return [];
  const raw = (customFields as Record<string, unknown>)[fieldId];
  if (typeof raw === 'string') return [raw];
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : [];
}

/** Фильтрует участников проекта по роли `assistant | observer | participant`. */
function collectRoleUserIds(
  rows: readonly { userId: string; source: string }[],
  role: string,
): string[] {
  if (role === 'assistant')
    return rows.filter((r) => r.source === 'assistant').map((r) => r.userId);
  if (role === 'observer') return rows.filter((r) => r.source === 'observer').map((r) => r.userId);
  return rows.filter((r) => r.source === 'member' || r.source === 'task').map((r) => r.userId);
}
