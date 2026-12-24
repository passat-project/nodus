import { Inject, Injectable, Optional } from '@nestjs/common';
import type { ProjectRoleSource, ProjectTypeRole } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../../core/ports/org-structure.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { ABSENCES_READER, type AbsencesReader } from '../../absences/ports/absences-reader.port.js';
import { ProjectParticipantsRepository } from '../project-participants.repository.js';
import { ProjectTypesRepository } from '../project-types.repository.js';
import { ProjectsRepository } from '../projects.repository.js';

/** Итог вычисления исполнителя по именованной роли типа проекта (#38 п.13). */
export interface ResolvedProjectRole {
  /** Итоговый `userId` (либо найденный по роли, либо `null`, если источник пуст). */
  userId: string | null;
  /** Название роли (для подсказок и пометок при пустом источнике). */
  roleName: string | null;
  /** Был ли выполнен фолбэк на руководителя проекта (для режима без окна). */
  fallbackToManager: boolean;
  /** Итоговый `userId` с учётом фолбэка на руководителя проекта. */
  effectiveUserId: string | null;
}

/**
 * Резолвер именованных ролей типа проекта (#38 п.13, ADR-0065 п.10):
 * 1. Роль — атрибут проекта типа `user`, привязанный к типу проекта (`fieldId`).
 * 2. Если в конкретном проекте в этом атрибуте назначен активный сотрудник,
 *    берётся он (переопределение главнее живого источника типа).
 * 3. Иначе используется живой `role.source` типа проекта (не копируется в проект):
 *    - `none` — нет исполнителя;
 *    - `user` — конкретный активный сотрудник;
 *    - `department_head` — руководитель подразделения;
 *    - `present_in_department` — руководитель, если на месте сегодня, иначе
 *      первый присутствующий активный сотрудник подразделения по алфавиту
 *      (по модулю отсутствий `ABSENCES_READER`).
 * 4. В секретном проекте (ADR-0030) состав никогда не расширяется: кандидат,
 *    не являющийся участником (`source !== 'observer'`), считается ненайденным.
 */
@Injectable()
export class ProjectRoleResolverService {
  constructor(
    private readonly projects: ProjectsRepository,
    private readonly projectTypes: ProjectTypesRepository,
    private readonly participants: ProjectParticipantsRepository,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
    @Optional() @Inject(ABSENCES_READER) private readonly absences?: AbsencesReader,
  ) {}

  /** Вычисляет активного и допустимого для проекта сотрудника по `roleFieldId` (без фолбэка). */
  async resolveRoleUserId(
    projectId: string,
    roleFieldId: string,
    tx?: TransactionClient,
  ): Promise<string | null> {
    const resolved = await this.resolveForProject(projectId, roleFieldId, tx);
    return resolved.userId;
  }

  /**
   * Вычисляет исполнителя роли для проекта вместе с названием роли и фолбэком
   * на руководителя проекта (для автоматического создания без окна, #38 п.13).
   */
  async resolveForProject(
    projectId: string,
    roleFieldId: string,
    tx?: TransactionClient,
  ): Promise<ResolvedProjectRole> {
    const project = await this.projects.findById(projectId, tx);
    if (!project) {
      return { userId: null, roleName: null, fallbackToManager: false, effectiveUserId: null };
    }
    const type = await this.projectTypes.findById(project.typeId, tx);
    const role = (type?.roles ?? []).find((entry) => entry.fieldId === roleFieldId) ?? null;
    if (!role) {
      const fallbackUserId = await this.resolveActiveFallbackUserId(project, tx);
      return {
        userId: null,
        roleName: null,
        fallbackToManager: true,
        effectiveUserId: fallbackUserId,
      };
    }

    const secretMembers =
      project.visibility === 'secret' ? await this.secretAssigneeIds(projectId, tx) : null;

    // 1. Переопределение в самом проекте (`project.customFields[roleFieldId]`).
    const rawValues =
      project.customFields !== null && typeof project.customFields === 'object'
        ? (project.customFields as Record<string, unknown>)
        : {};
    const overrideId =
      typeof rawValues[roleFieldId] === 'string' && rawValues[roleFieldId].length > 0
        ? (rawValues[roleFieldId] as string)
        : null;
    if (overrideId) {
      const validOverride = await this.pickValidCandidate([overrideId], secretMembers, tx);
      if (validOverride) {
        return {
          userId: validOverride,
          roleName: role.name,
          fallbackToManager: false,
          effectiveUserId: validOverride,
        };
      }
    }

    // 2. Живой источник по умолчанию из типа проекта.
    const fromSource = await this.resolveSource(role.source, secretMembers, tx);
    if (fromSource) {
      return {
        userId: fromSource,
        roleName: role.name,
        fallbackToManager: false,
        effectiveUserId: fromSource,
      };
    }

    const fallbackUserId = await this.resolveActiveFallbackUserId(project, tx);
    return {
      userId: null,
      roleName: role.name,
      fallbackToManager: true,
      effectiveUserId: fallbackUserId,
    };
  }

  /**
   * Резервный активный исполнитель при пустой роли: активный РП → активный помощник → `null`.
   * Исключает назначение уволенного руководителя на автозадачи.
   */
  private async resolveActiveFallbackUserId(
    project: { id: string; managerId: string },
    tx?: TransactionClient,
  ): Promise<string | null> {
    const activeManager = await this.profiles.filterActiveUserIds([project.managerId], tx);
    if (activeManager.includes(project.managerId)) return project.managerId;
    const rows = await this.participants.rowsOfProject(project.id, tx);
    const assistantIds = rows.filter((r) => r.source === 'assistant').map((r) => r.userId);
    if (assistantIds.length === 0) return null;
    const activeAssistants = new Set(await this.profiles.filterActiveUserIds(assistantIds, tx));
    return assistantIds.find((id) => activeAssistants.has(id)) ?? null;
  }

  /** Вычисляет исполнителя по роли для превью стартовых работ (до создания проекта). */
  async resolveForTypePreview(
    role: ProjectTypeRole,
    customFields: Record<string, unknown> | undefined,
    secretMemberIds: ReadonlySet<string> | null,
    tx?: TransactionClient,
  ): Promise<string | null> {
    const rawOverride = customFields?.[role.fieldId];
    if (typeof rawOverride === 'string' && rawOverride.length > 0) {
      const valid = await this.pickValidCandidate([rawOverride], secretMemberIds, tx);
      if (valid) return valid;
    }
    return this.resolveSource(role.source, secretMemberIds, tx);
  }

  /** Вычисляет кандидата по источнику роли с учётом активности, отсутствий и секретности. */
  private async resolveSource(
    source: ProjectRoleSource,
    secretMembers: ReadonlySet<string> | null,
    tx?: TransactionClient,
  ): Promise<string | null> {
    switch (source.kind) {
      case 'none':
        return null;
      case 'user':
        return this.pickValidCandidate([source.userId], secretMembers, tx);
      case 'department_head': {
        const heads = await this.org.headsOf([source.departmentId], tx);
        const headId = heads.get(source.departmentId);
        return headId ? this.pickValidCandidate([headId], secretMembers, tx) : null;
      }
      case 'present_in_department': {
        const [heads, deptMemberIds] = await Promise.all([
          this.org.headsOf([source.departmentId], tx),
          this.profiles.findIdsByDepartment
            ? this.profiles.findIdsByDepartment(source.departmentId, tx)
            : Promise.resolve([]),
        ]);
        const headId = heads.get(source.departmentId) ?? null;
        // Порядок приоритета (ADR-0057 / ADR-0065 п.10): сначала руководитель,
        // затем активные сотрудники подразделения в алфавитном порядке ФИО.
        const ordered = [
          ...(headId ? [headId] : []),
          ...deptMemberIds.filter((id) => id !== headId),
        ];
        if (ordered.length === 0) return null;
        const allowed = secretMembers ? ordered.filter((id) => secretMembers.has(id)) : ordered;
        if (allowed.length === 0) return null;
        const [activeIds, absentIds] = await Promise.all([
          this.profiles.filterActiveUserIds(allowed, tx),
          this.absences
            ? this.absences.absentUserIdsNow(allowed, tx)
            : Promise.resolve(new Set<string>()),
        ]);
        const activeSet = new Set(activeIds);
        return allowed.find((id) => activeSet.has(id) && !absentIds.has(id)) ?? null;
      }
    }
  }

  /** Возвращает первого активного (и допущенного в секретный проект) кандидата. */
  private async pickValidCandidate(
    candidateIds: readonly string[],
    secretMembers: ReadonlySet<string> | null,
    tx?: TransactionClient,
  ): Promise<string | null> {
    const filtered = secretMembers
      ? candidateIds.filter((id) => secretMembers.has(id))
      : [...candidateIds];
    if (filtered.length === 0) return null;
    const active = await this.profiles.filterActiveUserIds(filtered, tx);
    const activeSet = new Set(active);
    return filtered.find((id) => activeSet.has(id)) ?? null;
  }

  /** Участники секретного проекта, которым можно назначать задачи (наблюдатели исключены). */
  private async secretAssigneeIds(projectId: string, tx?: TransactionClient): Promise<Set<string>> {
    const rows = await this.participants.rowsOfProject(projectId, tx);
    return new Set(rows.filter((row) => row.source !== 'observer').map((row) => row.userId));
  }
}
