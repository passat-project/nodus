import { Inject, Injectable } from '@nestjs/common';
import { Permission } from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import {
  PROJECT_CHAT_READER,
  PROJECT_READER,
  type ProjectChatReader,
  type ProjectReader,
} from '../projects/ports/project-reader.port.js';
import type { KbSpaceAccessRecord } from './kb-access.repository.js';

/** Результат маршрутизации realtime-события Базы знаний в `apps/gateway` (#1709). */
export interface KbRealtimeRouting {
  readonly realtimeBroadcast?: true;
  readonly audience?: string[];
}

/** Состояние проекта для расчёта видимости проектной БЗ. */
type ProjectKnowledgeState = { status: string; visibility: 'open' | 'secret'; name: string };

/**
 * Расчёт realtime-аудитории событий модуля «База знаний» (I8, #1709).
 *
 * Правила безопасности (fail-closed):
 * - `realtimeBroadcast: true` выдаётся ТОЛЬКО для неархивных общедоступных баз знаний
 *   (системных, корпоративных с `readMode === 'all'`, проектных открытых проектов)
 *   и опубликованных страниц под опубликованными предками;
 * - ограниченные корпоративные базы, архивные базы, секретные проекты и черновики/архивные
 *   страницы маршрутизируются строго адресно через `audience` без выхода в `PRESENCE_ROOM`.
 */
@Injectable()
export class KbAudienceService {
  constructor(
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roles: RoleMembershipReader,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(PROJECT_CHAT_READER) private readonly projectChat: ProjectChatReader,
  ) {}

  /** Вычисляет маршрутизацию для событий пространства (`SPACE_*`). */
  async forSpace(
    space: KbSpaceAccessRecord,
    actorId: string,
    tx?: TransactionClient,
    opts?: { previousSpace?: KbSpaceAccessRecord },
  ): Promise<KbRealtimeRouting> {
    const projectStates = await this.loadProjectStates([space, opts?.previousSpace], tx);
    if (this.isSpacePublic(space, projectStates)) {
      return { realtimeBroadcast: true };
    }
    if (opts?.previousSpace && this.isSpacePublic(opts.previousSpace, projectStates)) {
      return { realtimeBroadcast: true };
    }

    const audience = await this.collectSpaceAudience(space, false, projectStates, tx);
    if (opts?.previousSpace) {
      const prevAudience = await this.collectSpaceAudience(
        opts.previousSpace,
        false,
        projectStates,
        tx,
      );
      for (const id of prevAudience) audience.add(id);
    }
    audience.add(actorId);
    return { audience: [...audience] };
  }

  /** Вычисляет маршрутизацию для событий страницы или папки (`PAGE_*`). */
  async forPage(
    space: KbSpaceAccessRecord,
    page: { status: string; authorId: string },
    actorId: string | null,
    tx?: TransactionClient,
    opts?: {
      previousStatus?: string;
      ancestors?: readonly { status: string; authorId: string }[];
    },
  ): Promise<KbRealtimeRouting> {
    const ancestors = opts?.ancestors ?? [];
    const ancestorsPublished = ancestors.every((item) => item.status === 'published');
    const publiclyVisible =
      ancestorsPublished && (page.status === 'published' || opts?.previousStatus === 'published');

    const projectStates = await this.loadProjectStates([space], tx);
    const spacePublic = this.isSpacePublic(space, projectStates);
    if (publiclyVisible && spacePublic) {
      return { realtimeBroadcast: true };
    }
    // Если в общедоступной корпоративной базе редактировать могут все — черновики видны всем.
    if (
      !space.archivedAt &&
      space.kind === 'corporate' &&
      !space.isSystem &&
      space.readMode === 'all' &&
      space.editMode === 'all'
    ) {
      return { realtimeBroadcast: true };
    }

    const editorsOnly = !publiclyVisible;
    const audience = await this.collectSpaceAudience(space, editorsOnly, projectStates, tx);
    if (actorId) audience.add(actorId);

    // Автора-нередактора добавляем только в режиме `editorsOnly`, когда ВСЕ неопубликованные
    // узлы цепочки (текущий узел и предки) принадлежат ему одному и он по-прежнему имеет `canRead` на базу.
    if (editorsOnly) {
      const soleAuthorId = this.findSoleHiddenAuthor(page, ancestors, opts?.previousStatus);
      if (soleAuthorId && !audience.has(soleAuthorId)) {
        const canReadSpace =
          spacePublic ||
          (await this.collectSpaceAudience(space, false, projectStates, tx)).has(soleAuthorId);
        if (canReadSpace) audience.add(soleAuthorId);
      }
    }
    return { audience: [...audience] };
  }

  /** Вычисляет маршрутизацию для подключения/отключения справочника в проекте (`SPACE_LINKED/UNLINKED`). */
  async forProjectLink(
    projectId: string,
    space: KbSpaceAccessRecord | null,
    actorId: string,
    tx?: TransactionClient,
  ): Promise<KbRealtimeRouting> {
    const projectStates = await this.projects.knowledgeStates([projectId], tx);
    const projectState = projectStates.get(projectId);
    const projectOpen = projectState?.visibility === 'open';
    const spacePublic = Boolean(
      space && !space.archivedAt && (space.isSystem || space.readMode === 'all'),
    );

    if (projectOpen && spacePublic) {
      return { realtimeBroadcast: true };
    }

    const audience = new Set<string>([actorId]);
    if (spacePublic) {
      // Общедоступный справочник в секретном/неизвестном проекте: видят участники проекта + view_secret.
      const projectAudience = await this.collectProjectAudience(
        projectId,
        'secret',
        false,
        false,
        tx,
      );
      for (const id of projectAudience) audience.add(id);
      return { audience: [...audience] };
    }

    const spaceReaders = space
      ? await this.collectSpaceAudience(space, false, projectStates, tx)
      : new Set<string>();
    if (projectOpen) {
      for (const id of spaceReaders) audience.add(id);
      return { audience: [...audience] };
    }

    // Ограниченный справочник + секретный проект: только пересечение читателей базы и проекта.
    const projectAudience = await this.collectProjectAudience(
      projectId,
      'secret',
      false,
      false,
      tx,
    );
    for (const id of spaceReaders) {
      if (projectAudience.has(id)) audience.add(id);
    }
    return { audience: [...audience] };
  }

  /** Батчево загружает состояние связанных проектов один раз на вызов (без повторных SELECT). */
  private async loadProjectStates(
    spaces: readonly (KbSpaceAccessRecord | undefined)[],
    tx?: TransactionClient,
  ): Promise<Map<string, ProjectKnowledgeState>> {
    const projectIds = [
      ...new Set(
        spaces
          .filter((s): s is KbSpaceAccessRecord =>
            Boolean(s && s.kind === 'project' && s.projectId),
          )
          .map((s) => s.projectId as string),
      ),
    ];
    if (projectIds.length === 0) return new Map();
    return this.projects.knowledgeStates(projectIds, tx);
  }

  /** Проверяет, доступна ли база знаний всем сотрудникам (допустим ли broadcast). */
  private isSpacePublic(
    space: KbSpaceAccessRecord,
    projectStates: Map<string, ProjectKnowledgeState>,
  ): boolean {
    if (space.archivedAt) return false;
    if (space.isSystem) return true;
    if (space.kind === 'corporate') {
      return space.readMode === 'all';
    }
    if (!space.projectId) return false;
    const state = projectStates.get(space.projectId);
    return Boolean(state && state.visibility === 'open');
  }

  /**
   * Возвращает единого автора всех неопубликованных узлов цепочки (страницы и предков),
   * если такой автор ровно один; иначе `null` (сторонние авторы не видят чужой черновик/архив).
   */
  private findSoleHiddenAuthor(
    page: { status: string; authorId: string },
    ancestors: readonly { status: string; authorId: string }[],
    previousStatus?: string,
  ): string | null {
    const hiddenAuthors = new Set<string>();
    if (page.status !== 'published' || (previousStatus && previousStatus !== 'published')) {
      hiddenAuthors.add(page.authorId);
    }
    for (const ancestor of ancestors) {
      if (ancestor.status !== 'published') hiddenAuthors.add(ancestor.authorId);
    }
    if (hiddenAuthors.size !== 1) return null;
    return [...hiddenAuthors][0] ?? null;
  }

  /** Собирает адресную аудиторию базы знаний (полную или только редакторов/управляющих). */
  private async collectSpaceAudience(
    space: KbSpaceAccessRecord,
    editorsOnly: boolean,
    projectStates: Map<string, ProjectKnowledgeState>,
    tx?: TransactionClient,
  ): Promise<Set<string>> {
    const audience = new Set<string>();

    if (space.kind === 'corporate') {
      // В корпоративной несистемной БЗ куратор имеет `canManage`; в проектной `curatorId` прав не даёт.
      if (!space.isSystem && space.curatorId) audience.add(space.curatorId);
      const managers = await this.roles.holdersOf(Permission.KB_MANAGE_ALL, tx);
      for (const holder of managers) audience.add(holder.id);
      if (space.archivedAt || space.isSystem) return audience;

      const matchingRules = editorsOnly
        ? space.accessRules.filter((rule) => rule.level === 'edit')
        : space.accessRules;
      await this.expandCorporateRules(matchingRules, audience, tx);
      return audience;
    }

    if (!space.projectId) return audience;
    const state = projectStates.get(space.projectId);
    if (!state) return audience;

    const projectUsers = await this.collectProjectAudience(
      space.projectId,
      state.visibility,
      editorsOnly || Boolean(space.archivedAt),
      space.projectEditMode === 'managers' || Boolean(space.archivedAt),
      tx,
    );
    for (const id of projectUsers) audience.add(id);
    return audience;
  }

  /** Разворачивает правила `kb_space_access` (`user`, `role`, `department`) в `userId` батчево. */
  private async expandCorporateRules(
    rules: readonly { subjectKind: string; subjectId: string }[],
    target: Set<string>,
    tx?: TransactionClient,
  ): Promise<void> {
    const roleIds: string[] = [];
    const deptIds: string[] = [];
    for (const rule of rules) {
      if (rule.subjectKind === 'user') target.add(rule.subjectId);
      else if (rule.subjectKind === 'role') roleIds.push(rule.subjectId);
      else if (rule.subjectKind === 'department') deptIds.push(rule.subjectId);
    }
    if (roleIds.length > 0 && this.roles.memberIdsOfRoles) {
      const roleUsers = await this.roles.memberIdsOfRoles(roleIds, tx);
      for (const id of roleUsers) target.add(id);
    }
    if (deptIds.length > 0 && this.users.findIdsByDepartments) {
      const deptUsers = await this.users.findIdsByDepartments(deptIds, tx);
      for (const id of deptUsers) target.add(id);
    }
  }

  /** Собирает аудиторию проектной БЗ с изоляцией секретных проектов. */
  private async collectProjectAudience(
    projectId: string,
    visibility: 'open' | 'secret',
    editorsOnly: boolean,
    managersOnly: boolean,
    tx?: TransactionClient,
  ): Promise<Set<string>> {
    const audience = new Set<string>();
    if (editorsOnly) {
      const rolesToFetch = managersOnly
        ? (['manager', 'assistant'] as const)
        : (['manager', 'assistant', 'participant'] as const);
      const roleUsers = await this.projects.usersWithRoles(projectId, rolesToFetch, tx);
      for (const id of roleUsers) audience.add(id);
    } else {
      const roster = await this.projectChat.roster(projectId, tx);
      if (roster) {
        audience.add(roster.managerId);
        for (const id of roster.memberIds) audience.add(id);
      }
    }

    if (visibility === 'secret') {
      const secretViewers = await this.roles.holdersOf(Permission.PROJECT_VIEW_SECRET, tx);
      if (!editorsOnly) {
        for (const holder of secretViewers) audience.add(holder.id);
      } else {
        // Для черновиков/архива секретного проекта чистый `project.view_secret` прав правки не даёт:
        // добавляем только пересечение с `project.manage` или `kb.manage_all`.
        const [projectManagers, kbManagers] = await Promise.all([
          this.roles.holdersOf(Permission.PROJECT_MANAGE, tx),
          this.roles.holdersOf(Permission.KB_MANAGE_ALL, tx),
        ]);
        const managerIds = new Set([
          ...projectManagers.map((h) => h.id),
          ...kbManagers.map((h) => h.id),
        ]);
        for (const holder of secretViewers) {
          if (managerIds.has(holder.id)) audience.add(holder.id);
        }
      }
    } else {
      const [projectManagers, kbManagers] = await Promise.all([
        this.roles.holdersOf(Permission.PROJECT_MANAGE, tx),
        this.roles.holdersOf(Permission.KB_MANAGE_ALL, tx),
      ]);
      for (const holder of projectManagers) audience.add(holder.id);
      for (const holder of kbManagers) audience.add(holder.id);
    }
    return audience;
  }
}
