import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  Permission,
  type KbReadOnlyReason,
  type KbSpaceAccessState,
  type ProjectRole,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import { AiPrivacyContext } from '../../core/privacy/ai-privacy-context.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../core/ports/org-structure.port.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import {
  PROJECT_READER,
  type ProjectReader,
  type ProjectViewScope,
} from '../projects/ports/project-reader.port.js';
import { KbAccessRepository, type KbSpaceAccessRecord } from './kb-access.repository.js';

/** Актёр проверки прав доступа в модуле «База знаний». */
export interface KbActor {
  id: string;
  permissions: readonly string[];
}

/** Предзагруженный контекст пользователя для батч-расчёта прав без N+1 запросов. */
interface ResolvedActorContext {
  roleIds: Set<string>;
  departmentIds: Set<string>;
  projectScope: ProjectViewScope | null;
  projectStates: Map<string, { status: string; visibility: 'open' | 'secret'; name: string }>;
  projectRoles: Record<string, ProjectRole[]>;
}

/** Закрытый ответ «нет доступа» без раскрытия деталей. */
const NO_ACCESS: KbSpaceAccessState = {
  canRead: false,
  canEdit: false,
  canManage: false,
  readOnlyReason: 'no_edit_access',
};

/**
 * Единая служба расчёта прав доступа модуля «База знаний» (#1208, ADR-0059).
 *
 * Реализует два слоя прав:
 * 1) глобальные права модуля (`kb.space.create`, `kb.manage_all`);
 * 2) правила уровня базы знаний: корпоративные (роли, подразделения с предками, сотрудники)
 *    и проектные (наследование видимости, секретности и архивности проекта без обхода `kb.manage_all`).
 */
@Injectable()
export class KbAccessService {
  constructor(
    private readonly repository: KbAccessRepository,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roles: RoleMembershipReader,
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
  ) {}

  /** Вычисляет эффективные права пользователя на одну базу знаний. */
  async resolveSpaceAccess(
    space: KbSpaceAccessRecord,
    actor: KbActor,
    options: { fresh?: boolean } = {},
  ): Promise<KbSpaceAccessState> {
    const map = await this.resolveSpacesAccess([space], actor, options);
    return map.get(space.id) ?? NO_ACCESS;
  }

  /**
   * Пакетно вычисляет права пользователя на список баз знаний за константное число запросов к БД.
   */
  async resolveSpacesAccess(
    spaces: readonly KbSpaceAccessRecord[],
    actor: KbActor,
    options: { fresh?: boolean } = {},
  ): Promise<Map<string, KbSpaceAccessState>> {
    const result = new Map<string, KbSpaceAccessState>();
    if (spaces.length === 0) return result;

    const hasCorporate = spaces.some((space) => space.kind === 'corporate');
    const projectIds = [
      ...new Set(
        spaces
          .filter((space) => space.kind === 'project' && space.projectId)
          .map((space) => space.projectId as string),
      ),
    ];

    const [roleIdsList, departmentIdsList, projectScope, projectStates, projectRoles] =
      await Promise.all([
        hasCorporate ? this.roles.effectiveRoleIds(actor.id) : Promise.resolve([]),
        hasCorporate ? this.org.departmentAncestorIds(actor.id) : Promise.resolve([]),
        projectIds.length > 0
          ? options.fresh
            ? this.projects.freshViewScopeFor(actor)
            : this.projects.viewScopeFor(actor)
          : Promise.resolve(null),
        projectIds.length > 0
          ? this.projects.knowledgeStates(projectIds)
          : Promise.resolve(new Map()),
        projectIds.length > 0 ? this.projects.rolesIn(actor.id, projectIds) : Promise.resolve({}),
      ]);

    const ctx: ResolvedActorContext = {
      roleIds: new Set(roleIdsList),
      departmentIds: new Set(departmentIdsList),
      projectScope,
      projectStates,
      projectRoles,
    };

    for (const space of spaces) {
      result.set(
        space.id,
        space.kind === 'project'
          ? this.evaluateProjectSpace(space, actor, ctx)
          : this.evaluateCorporateSpace(space, actor, ctx),
      );
    }
    return result;
  }

  /**
   * Проверяет видимость конкретной страницы/папки:
   * опубликованные видны всем читателям базы; черновики и архив — редакторам базы или автору.
   */
  canReadPage(
    page: { status: string; authorId: string },
    spaceAccess: KbSpaceAccessState,
    actorId: string,
  ): boolean {
    if (!spaceAccess.canRead) return false;
    if (AiPrivacyContext.shouldExcludeConfidential() && page.status !== 'published') {
      return false;
    }
    if (page.status === 'published') return true;
    return spaceAccess.canEdit || page.authorId === actorId;
  }

  /** Требует доступ на чтение базы; невидимая база отвечает 404 без оракула существования. */
  assertSpaceReadable(access: KbSpaceAccessState): void {
    if (!access.canRead) {
      throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge base not found');
    }
  }

  /**
   * Требует право записи в базу знаний:
   * - нет чтения → 404;
   * - архивная база или архивный проект → 409 (`KB_SPACE_ARCHIVED` / `KB_SPACE_READ_ONLY`);
   * - нет прав редактирования → 403.
   */
  assertSpaceWritable(access: KbSpaceAccessState): void {
    this.assertSpaceReadable(access);
    if (access.readOnlyReason === 'system_managed') {
      throw new DomainException(ErrorCode.KB_SPACE_READ_ONLY, 'System knowledge base is read-only');
    }
    if (access.readOnlyReason === 'space_archived') {
      throw new DomainException(ErrorCode.KB_SPACE_ARCHIVED, 'Knowledge base is archived');
    }
    if (access.readOnlyReason === 'project_archived') {
      throw new DomainException(
        ErrorCode.KB_SPACE_READ_ONLY,
        'Project is archived; knowledge base is read-only',
      );
    }
    if (!access.canEdit) {
      throw new DomainException(ErrorCode.FORBIDDEN, 'No edit access to knowledge base');
    }
  }

  /**
   * Требует право управления настройками/доступом базы знаний (`canManage`).
   * Если `allowArchived = false`, запрещает изменение архивной базы или архивного проекта.
   */
  assertSpaceManageable(
    access: KbSpaceAccessState,
    options: { allowArchived?: boolean } = {},
  ): void {
    this.assertSpaceReadable(access);
    if (access.readOnlyReason === 'system_managed') {
      throw new DomainException(ErrorCode.KB_SPACE_READ_ONLY, 'System knowledge base is read-only');
    }
    if (!options.allowArchived && access.readOnlyReason === 'project_archived') {
      throw new DomainException(
        ErrorCode.KB_SPACE_READ_ONLY,
        'Project is archived; knowledge base is read-only',
      );
    }
    if (!options.allowArchived && access.readOnlyReason === 'space_archived') {
      throw new DomainException(ErrorCode.KB_SPACE_ARCHIVED, 'Knowledge base is archived');
    }
    if (!access.canManage) {
      throw new DomainException(ErrorCode.FORBIDDEN, 'No manage access to knowledge base');
    }
  }

  /**
   * Возвращает состояние видимости и право управления БЗ для конкретного проекта
   * (вкладка «База знаний» карточки проекта, создание проектной БЗ, ярлыки справочников).
   */
  async resolveProjectKbRights(
    projectId: string,
    actor: KbActor,
    options: { fresh?: boolean } = {},
  ): Promise<{
    visible: boolean;
    archived: boolean;
    canManage: boolean;
    projectName: string | null;
  }> {
    const [scope, states, rolesByProject] = await Promise.all([
      options.fresh ? this.projects.freshViewScopeFor(actor) : this.projects.viewScopeFor(actor),
      this.projects.knowledgeStates([projectId]),
      this.projects.rolesIn(actor.id, [projectId]),
    ]);
    const state = states.get(projectId);
    if (!state || !scope.visibleProjectIds.includes(projectId)) {
      return { visible: false, archived: false, canManage: false, projectName: null };
    }
    const archived = state.status === 'archived';
    const roles = rolesByProject[projectId] ?? [];
    const isManager =
      roles.includes('manager') ||
      roles.includes('assistant') ||
      actor.permissions.includes(Permission.PROJECT_MANAGE) ||
      actor.permissions.includes(Permission.KB_MANAGE_ALL);
    return {
      visible: true,
      archived,
      canManage: !archived && isManager,
      projectName: state.name,
    };
  }

  /** Возвращает ID всех активных баз знаний, доступных актёру на чтение (pre-filter поиска). */
  async readableSpaceIds(actor: KbActor): Promise<string[]> {
    const spaces = await this.repository.findActiveSpacesForAccess();
    const accessMap = await this.resolveSpacesAccess(spaces, actor);
    const ids: string[] = [];
    for (const space of spaces) {
      if (accessMap.get(space.id)?.canRead) ids.push(space.id);
    }
    return ids;
  }

  /** Расчёт прав для проектной БЗ: секретность проекта нельзя обойти даже через `kb.manage_all`. */
  private evaluateProjectSpace(
    space: KbSpaceAccessRecord,
    actor: KbActor,
    ctx: ResolvedActorContext,
  ): KbSpaceAccessState {
    if (!space.projectId || !ctx.projectScope) return NO_ACCESS;
    const state = ctx.projectStates.get(space.projectId);
    if (!state || !ctx.projectScope.visibleProjectIds.includes(space.projectId)) {
      return NO_ACCESS;
    }
    if (
      AiPrivacyContext.shouldExcludeConfidential() &&
      (state.visibility !== 'open' || space.archivedAt !== null || state.status === 'archived')
    ) {
      return NO_ACCESS;
    }

    const roles = ctx.projectRoles[space.projectId] ?? [];
    const isProjectManager =
      roles.includes('manager') ||
      roles.includes('assistant') ||
      actor.permissions.includes(Permission.PROJECT_MANAGE);
    const isManager = isProjectManager || actor.permissions.includes(Permission.KB_MANAGE_ALL);

    // Архивную проектную БЗ видят только управляющие, но если проект не в архиве — её можно восстановить.
    if (space.archivedAt) {
      if (!isManager) return NO_ACCESS;
      return {
        canRead: true,
        canEdit: false,
        canManage: state.status !== 'archived',
        readOnlyReason: state.status === 'archived' ? 'project_archived' : 'space_archived',
      };
    }

    if (state.status === 'archived') {
      return {
        canRead: true,
        canEdit: false,
        canManage: false,
        readOnlyReason: 'project_archived',
      };
    }

    const isParticipant = roles.some((role) => role !== 'observer');
    const canEdit = isManager || (space.projectEditMode === 'participants' && isParticipant);
    return {
      canRead: true,
      canEdit,
      canManage: isManager,
      readOnlyReason: canEdit ? null : 'no_edit_access',
    };
  }

  /** Расчёт прав для корпоративной БЗ по правилам ролей, подразделений (с предками) и сотрудников. */
  private evaluateCorporateSpace(
    space: KbSpaceAccessRecord,
    actor: KbActor,
    ctx: ResolvedActorContext,
  ): KbSpaceAccessState {
    // Системная база (например «Руководство по Nodus», #1209) всегда только для чтения
    // даже для администраторов и кураторов: содержимое синхронизируется с версией портала.
    if (space.isSystem) {
      if (space.archivedAt) return NO_ACCESS;
      return {
        canRead: true,
        canEdit: false,
        canManage: false,
        readOnlyReason: 'system_managed',
      };
    }

    // Управляемый доступ: глобальное право `kb.manage_all` либо текущий куратор базы
    // (при создании `curatorId` ставится на создателя, но при смене куратора доступ отзывается).
    const canManage =
      actor.permissions.includes(Permission.KB_MANAGE_ALL) || space.curatorId === actor.id;

    if (space.archivedAt) {
      if (AiPrivacyContext.shouldExcludeConfidential()) return NO_ACCESS;
      if (!canManage) return NO_ACCESS;
      return {
        canRead: true,
        canEdit: false,
        canManage: true,
        readOnlyReason: 'space_archived',
      };
    }

    // Закрытая корпоративная БЗ (`readMode = 'restricted'`) исключается для облачного ИИ (#2038):
    // закрытые данные компании не должны отправляться в облачную LLM даже при наличии прав у актора.
    if (AiPrivacyContext.shouldExcludeConfidential() && space.readMode === 'restricted') {
      return NO_ACCESS;
    }

    const matchesRule = (level: 'read' | 'edit'): boolean =>
      space.accessRules.some((rule) => {
        if (rule.level !== level) return false;
        if (rule.subjectKind === 'user') return rule.subjectId === actor.id;
        if (rule.subjectKind === 'role') return ctx.roleIds.has(rule.subjectId);
        if (rule.subjectKind === 'department') return ctx.departmentIds.has(rule.subjectId);
        return false;
      });

    // Защита в глубину (#1709): при ограниченном чтении режим `editMode = 'all'` не открывает правку всем.
    const canEdit =
      canManage || (space.readMode === 'all' && space.editMode === 'all') || matchesRule('edit');
    const canRead = canEdit || space.readMode === 'all' || matchesRule('read');
    if (!canRead) return NO_ACCESS;

    const readOnlyReason: KbReadOnlyReason | null = canEdit ? null : 'no_edit_access';
    return { canRead, canEdit, canManage, readOnlyReason };
  }
}
