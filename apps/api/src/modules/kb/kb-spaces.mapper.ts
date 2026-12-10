import { Inject, Injectable } from '@nestjs/common';
import type {
  KbAccessLevel,
  KbAccessMode,
  KbAccessSubjectKind,
  KbProjectEditMode,
  KbSpaceAccessRule,
  KbSpaceAccessState,
  KbSpaceDetail,
  KbSpaceIcon,
  KbSpaceKind,
  KbSpaceSummary,
  ProjectRef,
  UserRef,
} from '@nodus/contracts';

import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../core/ports/org-structure.port.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import type { KbActor } from './kb-access.service.js';
import { KbSpacesRepository, type KbSpaceRow } from './kb-spaces.repository.js';

/**
 * Сборщик DTO баз знаний (`KbSpaceSummary` / `KbSpaceDetail`) (#1208).
 * Пакетно гидрирует кураторов, авторов, ссылки проектов, счётчики статей и подписи правил доступа.
 */
@Injectable()
export class KbSpacesMapper {
  constructor(
    private readonly repository: KbSpacesRepository,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roles: RoleMembershipReader,
  ) {}

  /** Преобразует список баз знаний в `KbSpaceSummary[]` без N+1 запросов. */
  async toSummaries(
    spaces: readonly KbSpaceRow[],
    accessBySpace: ReadonlyMap<string, KbSpaceAccessState>,
    actor: KbActor,
  ): Promise<KbSpaceSummary[]> {
    if (spaces.length === 0) return [];

    const userIds = [
      ...new Set(spaces.map((space) => space.curatorId).filter((id): id is string => Boolean(id))),
    ];
    const projectIds = [
      ...new Set(spaces.map((space) => space.projectId).filter((id): id is string => Boolean(id))),
    ];

    const [userRefs, projectRefs, counts] = await Promise.all([
      userIds.length > 0 ? this.users.findRefs(userIds) : Promise.resolve([]),
      projectIds.length > 0 ? this.projects.refsFor(actor, projectIds) : Promise.resolve([]),
      this.repository.countPublishedPagesBySpaces(spaces.map((space) => space.id)),
    ]);

    const userMap = new Map<string, UserRef>(userRefs.map((ref) => [ref.id, ref]));
    const projectMap = new Map<string, ProjectRef>(projectRefs.map((ref) => [ref.id, ref]));

    return spaces.map((space) => {
      const access = accessBySpace.get(space.id) ?? {
        canRead: false,
        canEdit: false,
        canManage: false,
        readOnlyReason: 'no_edit_access' as const,
      };
      return {
        id: space.id,
        kind: space.kind as KbSpaceKind,
        projectId: space.projectId,
        project: space.projectId ? (projectMap.get(space.projectId) ?? null) : null,
        name: space.name,
        slug: space.slug,
        description: space.description,
        icon: space.icon as KbSpaceIcon,
        tone: space.tone,
        readMode: space.readMode as KbAccessMode,
        editMode: space.editMode as KbAccessMode,
        projectEditMode: space.projectEditMode as KbProjectEditMode,
        curator: space.curatorId ? (userMap.get(space.curatorId) ?? null) : null,
        pageCount: counts.get(space.id) ?? 0,
        isSystem: space.isSystem,
        archivedAt: space.archivedAt ? space.archivedAt.toISOString() : null,
        updatedAt: space.updatedAt.toISOString(),
        access,
      };
    });
  }

  /** Преобразует одну базу знаний в подробную карточку `KbSpaceDetail`. */
  async toDetail(
    space: KbSpaceRow,
    access: KbSpaceAccessState,
    actor: KbActor,
  ): Promise<KbSpaceDetail> {
    const summaries = await this.toSummaries([space], new Map([[space.id, access]]), actor);
    const summary = summaries[0]!;
    const [creatorRefs, accessRules] = await Promise.all([
      this.users.findRefs([space.createdById]),
      access.canManage && space.kind === 'corporate'
        ? this.hydrateAccessRules(space)
        : Promise.resolve([]),
    ]);

    return {
      ...summary,
      createdBy: creatorRefs[0] ?? null,
      createdAt: space.createdAt.toISOString(),
      accessRules,
    };
  }

  /** Подписывает субъекты правил доступа (роли, подразделения, сотрудники) человеческими именами. */
  private async hydrateAccessRules(space: KbSpaceRow): Promise<KbSpaceAccessRule[]> {
    if (space.accessRules.length === 0) return [];
    const roleIds = space.accessRules
      .filter((rule) => rule.subjectKind === 'role')
      .map((rule) => rule.subjectId);
    const deptIds = space.accessRules
      .filter((rule) => rule.subjectKind === 'department')
      .map((rule) => rule.subjectId);
    const userIds = space.accessRules
      .filter((rule) => rule.subjectKind === 'user')
      .map((rule) => rule.subjectId);

    const [roleRefs, deptRefs, userRefs] = await Promise.all([
      roleIds.length > 0 && this.roles.roleRefs
        ? this.roles.roleRefs(roleIds)
        : Promise.resolve([]),
      deptIds.length > 0 ? this.org.departmentRefs(deptIds) : Promise.resolve([]),
      userIds.length > 0 ? this.users.findRefs(userIds) : Promise.resolve([]),
    ]);

    const roleMap = new Map(roleRefs.map((ref) => [ref.id, ref.name]));
    const deptMap = new Map(deptRefs.map((ref) => [ref.id, ref.name]));
    const userMap = new Map(userRefs.map((ref) => [ref.id, ref.displayName]));

    return space.accessRules.map((rule) => {
      let subjectLabel = rule.subjectId;
      if (rule.subjectKind === 'role') subjectLabel = roleMap.get(rule.subjectId) ?? rule.subjectId;
      if (rule.subjectKind === 'department') {
        subjectLabel = deptMap.get(rule.subjectId) ?? rule.subjectId;
      }
      if (rule.subjectKind === 'user') subjectLabel = userMap.get(rule.subjectId) ?? rule.subjectId;
      return {
        id: rule.id,
        subjectKind: rule.subjectKind as KbAccessSubjectKind,
        subjectId: rule.subjectId,
        subjectLabel,
        level: rule.level as KbAccessLevel,
      };
    });
  }
}
