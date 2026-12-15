import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  effectiveFilterTree,
  ErrorCode,
  normalizeTypeConfig,
  Permission,
  SystemRole,
  VIEWS_EVENTS,
  type AuthUser,
  type CreateSavedViewBody,
  type FilterGroup,
  type ListEntity,
  type SavedView,
  type UpdateSavedViewBody,
  type ViewsWorkspaceQuery,
} from '@nodus/contracts';

import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import { REGISTRY_READER, type RegistryReader } from '../registries/ports/registry-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../workflows/ports/process-catalog-reader.port.js';
import { FilterDefaultsRepository } from './filter-defaults.repository.js';
import type { SavedViewScopeContext } from './ports/saved-view-reader.port.js';
import {
  resolveLevel,
  savedViewDto,
  SavedViewsRepository,
  type SavedViewRow,
} from './saved-views.repository.js';

/** Чем является пользователь для рамки проекта. */
type FrameRole = 'management' | 'member' | 'visible' | 'hidden';

/** Белый список сущностей для каталога вкладок карточек (#637). */
const CARD_TAB_ENTITIES: ReadonlySet<ListEntity> = new Set(['task', 'letter', 'folder']);

/**
 * Единый сервис сохранённых фильтров списков (#435, #1319):
 * четыре уровня (`personal`, `project`, `type_default`, `company`) и четыре рамки
 * (`journal`, `project`, `type_default`, `registry`).
 *
 * Права:
 * - `level = 'company'` (только в рамке `journal`): строго `SystemRole.ADMIN` через
 *   `ROLE_MEMBERSHIP_READER.effectiveRoles(user.id)` (отклонение O1).
 * - `level = 'project'`: руководство проекта; `type_default`: `workflow.manage`.
 * - Секретный проект не-участнику и чужой `personal` → `404` без оракула.
 */
@Injectable()
export class SavedViewsService {
  constructor(
    private readonly repo: SavedViewsRepository,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Optional() @Inject(REGISTRY_READER) private readonly registries?: RegistryReader,
    @Optional() @Inject(ROLE_MEMBERSHIP_READER) private readonly roles?: RoleMembershipReader,
    @Optional() private readonly defaultsRepo?: FilterDefaultsRepository,
    @Optional() private readonly txRunner?: TransactionRunner,
    @Optional() private readonly events?: EventBus,
  ) {}

  async create(user: AuthUser, body: CreateSavedViewBody): Promise<SavedView> {
    const level = resolveLevel(body);
    if (body.level !== undefined && body.level !== level) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'View level does not match its scope',
        { scope: body.scope.kind, level: body.level },
        422,
      );
    }
    await this.assertCanWrite(user, body, level);

    const runCreate = async (tx?: Parameters<SavedViewsRepository['create']>[3]) => {
      const row = tx
        ? await this.repo.create(body, level, user.id, tx)
        : await this.repo.create(body, level, user.id);
      if (level === 'company' && this.events && tx) {
        const viewKey =
          body.scope.kind === 'journal' ? (body.scope.viewKey ?? body.entity) : body.entity;
        await this.events.emit(
          tx,
          VIEWS_EVENTS.COMPANY_FILTERS_CHANGED,
          { viewKey, entity: body.entity, kind: 'filter' },
          { actorId: user.id },
        );
      }
      return row;
    };

    const row =
      level === 'company' && this.txRunner
        ? await this.txRunner.run((tx) => runCreate(tx))
        : await runCreate();
    return savedViewDto(row);
  }

  /** Список фильтров по рамке (`journal`, `project`, `type`, `registry`, `catalog`). */
  async list(
    user: AuthUser,
    frame:
      | { kind: 'journal'; entity?: ListEntity }
      | { kind: 'project'; projectId: string; entity?: ListEntity }
      | { kind: 'type'; typeId: string }
      | { kind: 'registry'; registryId: string }
      | { kind: 'catalog'; entity?: ListEntity },
  ): Promise<SavedView[]> {
    if (frame.kind === 'catalog') {
      return this.listCatalog(user, frame.entity);
    }
    if (frame.kind === 'journal') {
      const [company, personal] = await Promise.all([
        typeof this.repo.companyOf === 'function'
          ? this.repo.companyOf(frame.entity)
          : Promise.resolve([]),
        this.repo.personalOf(user.id, frame.entity),
      ]);
      return [...company, ...personal].map(savedViewDto);
    }
    if (frame.kind === 'type') {
      this.assertWorkflowManage(user);
      return (await this.repo.typeDefaults([frame.typeId])).map(savedViewDto);
    }
    if (frame.kind === 'registry') {
      if (!this.registries || !(await this.registries.canViewRegistry(frame.registryId, user))) {
        throw DomainException.notFound('Registry not found');
      }
      return (await this.repo.personalInRegistry(user.id, frame.registryId)).map(savedViewDto);
    }
    const role = await this.frameRole(user, frame.projectId);
    if (role === 'hidden') throw DomainException.notFound('Project not found');
    const [shared, personal, typeDefaults] = await Promise.all([
      this.repo.projectOf(frame.projectId),
      this.repo.personalInProject(user.id, frame.projectId),
      this.creatableTypeDefaults(frame.projectId, user.id),
    ]);
    const all = [...shared, ...personal, ...typeDefaults].filter(
      (row) => !frame.entity || row.entity === frame.entity,
    );
    const rank = (row: (typeof all)[number]) =>
      row.level === 'project' ? 0 : row.level === 'type_default' ? 1 : 2;
    return all
      .sort((a, b) => rank(a) - rank(b) || a.createdAt.getTime() - b.createdAt.getTime())
      .map(savedViewDto);
  }

  /** Сборка видимых фильтров для `GET /views/workspace` (общие + личные + проектные/реестровые). */
  async listForWorkspace(user: AuthUser, query: ViewsWorkspaceQuery): Promise<SavedView[]> {
    const journalRows = await this.repo.journalForWorkspace(user.id, query.entity, query.viewKey);
    const extra: SavedViewRow[] = [];

    if (query.projectId) {
      const role = await this.frameRole(user, query.projectId);
      if (role === 'hidden') throw DomainException.notFound('Project not found');
      const [projShared, projPersonal] = await Promise.all([
        this.repo.projectOf(query.projectId),
        this.repo.personalInProject(user.id, query.projectId),
      ]);
      for (const r of [...projShared, ...projPersonal]) {
        if (r.entity === query.entity) extra.push(r);
      }
    }

    if (query.registryId) {
      if (!this.registries || !(await this.registries.canViewRegistry(query.registryId, user))) {
        throw DomainException.notFound('Registry not found');
      }
      const regPersonal = await this.repo.personalInRegistry(user.id, query.registryId);
      for (const r of regPersonal) {
        if (r.entity === query.entity) extra.push(r);
      }
    }

    const dedup = new Map<string, SavedViewRow>();
    for (const r of [...journalRows, ...extra]) dedup.set(r.id, r);
    const rank = (r: SavedViewRow) => (r.level === 'company' ? 0 : r.level === 'project' ? 1 : 2);
    return [...dedup.values()]
      .sort((a, b) => rank(a) - rank(b) || a.createdAt.getTime() - b.createdAt.getTime())
      .map(savedViewDto);
  }

  async update(user: AuthUser, id: string, patch: UpdateSavedViewBody): Promise<SavedView> {
    const row = await this.rowForWrite(user, id);
    let nextLevel: { level: 'personal' | 'company'; ownerId: string | null } | undefined;
    const demotingFromCompany =
      row.level === 'company' && patch.level !== undefined && patch.level !== 'company';
    const promotingToCompany = row.level !== 'company' && patch.level === 'company';

    if (patch.level !== undefined && patch.level !== row.level) {
      if (
        row.scopeKind !== 'journal' ||
        (patch.level !== 'personal' && patch.level !== 'company')
      ) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Level transition is only allowed between personal and company in journal scope',
          { scope: row.scopeKind, from: row.level, to: patch.level },
          422,
        );
      }
      await this.assertSystemAdmin(user);
      nextLevel =
        patch.level === 'company'
          ? { level: 'company', ownerId: null }
          : { level: 'personal', ownerId: user.id };
    }

    const touchesCompany = row.level === 'company' || promotingToCompany || demotingFromCompany;

    const runUpdate = async (tx?: Parameters<SavedViewsRepository['update']>[4]) => {
      if (demotingFromCompany && this.defaultsRepo && tx) {
        await this.defaultsRepo.clearViewReferences(tx, row.id, user.id);
      }
      const updated = await this.repo.update(row.id, row, patch, nextLevel, tx);
      if (touchesCompany && this.events && tx) {
        await this.events.emit(
          tx,
          VIEWS_EVENTS.COMPANY_FILTERS_CHANGED,
          {
            viewKey: row.viewKey ?? row.entity,
            entity: row.entity as ListEntity,
            kind: 'filter',
          },
          { actorId: user.id },
        );
      }
      return updated;
    };

    const updated =
      (touchesCompany || demotingFromCompany) && this.txRunner
        ? await this.txRunner.run((tx) => runUpdate(tx))
        : await runUpdate();
    return savedViewDto(updated);
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    const row = await this.rowForWrite(user, id);
    const runRemove = async (tx?: Parameters<SavedViewsRepository['remove']>[1]) => {
      if (this.defaultsRepo && tx) {
        await this.defaultsRepo.clearViewReferences(tx, row.id);
      }
      await this.repo.remove(row.id, tx);
      if (row.level === 'company' && this.events && tx) {
        await this.events.emit(
          tx,
          VIEWS_EVENTS.COMPANY_FILTERS_CHANGED,
          {
            viewKey: row.viewKey ?? row.entity,
            entity: row.entity as ListEntity,
            kind: 'filter',
          },
          { actorId: user.id },
        );
      }
    };

    if (this.txRunner) {
      await this.txRunner.run((tx) => runRemove(tx));
    } else {
      await runRemove();
    }
  }

  /** Чтение одного сохранённого фильтра по id (чужой/скрытый — 404 без оракула). */
  async getById(user: AuthUser, id: string): Promise<SavedView> {
    const row = await this.repo.findById(id);
    if (!row || !(await this.canViewRow(user, row))) {
      throw DomainException.notFound('Saved view not found');
    }
    return savedViewDto(row);
  }

  /** Проверка видимости сохранённого фильтра по id (без оракула, #637). */
  async canViewById(
    actor: { id: string; permissions: readonly string[] },
    id: string,
  ): Promise<boolean> {
    const row = await this.repo.findById(id);
    if (!row) return false;
    return this.canViewRow(actor, row);
  }

  /** Резолв `?viewId=<uuid>` в дерево условий для списков и экспорта (#1319). */
  async resolveFilterTree(
    viewId: string,
    entity: ListEntity,
    actor: AuthUser,
    scopeCtx?: SavedViewScopeContext,
  ): Promise<FilterGroup> {
    const row = await this.repo.findById(viewId);
    if (!row || !(await this.canViewRow(actor, row))) {
      throw DomainException.notFound('Saved view not found');
    }
    if (row.entity !== entity) {
      throw new DomainException(
        ErrorCode.LIST_FIELD_INVALID,
        'Saved view entity mismatch',
        { viewId, expected: entity, actual: row.entity },
        422,
      );
    }
    if (
      row.scopeKind === 'project' &&
      scopeCtx?.projectId &&
      row.projectId !== scopeCtx.projectId
    ) {
      throw new DomainException(
        ErrorCode.LIST_FIELD_INVALID,
        'Project view cannot be applied outside its project scope',
        { viewId, projectId: scopeCtx.projectId },
        422,
      );
    }
    if (
      row.scopeKind === 'registry' &&
      scopeCtx?.registryId &&
      row.registryId !== scopeCtx.registryId
    ) {
      throw new DomainException(
        ErrorCode.LIST_FIELD_INVALID,
        'Registry view cannot be applied outside its registry scope',
        { viewId, registryId: scopeCtx.registryId },
        422,
      );
    }
    return effectiveFilterTree(savedViewDto(row));
  }

  /** Каталог доступных списков для вкладок карточек (#637): белый список `task|letter|folder`, включая `company`. */
  private async listCatalog(user: AuthUser, entity?: ListEntity): Promise<SavedView[]> {
    const [company, personal, candidates] = await Promise.all([
      typeof this.repo.companyOf === 'function' ? this.repo.companyOf(entity) : Promise.resolve([]),
      this.repo.personalOf(user.id, entity),
      this.repo.allTypeDefaults(),
    ]);
    const isAdmin = user.permissions.includes(Permission.WORKFLOW_MANAGE);
    const visibleTypeDefaults: typeof candidates = [];
    for (const row of candidates) {
      if (entity && row.entity !== entity) continue;
      if (!CARD_TAB_ENTITIES.has(row.entity as ListEntity) || row.typeId === null) continue;
      const type = await this.catalog.typeById(row.typeId);
      if (type) {
        if (type.archivedAt) continue;
        if (
          !isAdmin &&
          (!this.catalog.isTypeVisibleFor ||
            !(await this.catalog.isTypeVisibleFor(type.id, user.id)))
        ) {
          continue;
        }
      } else if (
        !this.projects?.isProjectTypeActive ||
        !(await this.projects.isProjectTypeActive(row.typeId))
      ) {
        continue;
      }
      visibleTypeDefaults.push(row);
    }
    const companyFiltered = company.filter((row) =>
      CARD_TAB_ENTITIES.has(row.entity as ListEntity),
    );
    const personalFiltered = personal.filter((row) =>
      CARD_TAB_ENTITIES.has(row.entity as ListEntity),
    );
    return [...visibleTypeDefaults, ...companyFiltered, ...personalFiltered].map(savedViewDto);
  }

  /** Единая проверка видимости строки `saved_views` без оракула (I8, fail-closed). */
  private async canViewRow(
    actor: { id: string; permissions: readonly string[] },
    row: SavedViewRow,
  ): Promise<boolean> {
    if (row.level === 'company') {
      return row.scopeKind === 'journal';
    }
    if (row.level === 'personal') {
      if (row.ownerId !== actor.id) return false;
      if (row.scopeKind === 'journal') return true;
      if (row.scopeKind === 'project') {
        return row.projectId ? (await this.frameRole(actor, row.projectId)) !== 'hidden' : false;
      }
      if (row.scopeKind === 'registry') {
        return Boolean(
          row.registryId &&
          this.registries &&
          (await this.registries.canViewRegistry(row.registryId, actor)),
        );
      }
      return false;
    }
    if (row.level === 'project') {
      if (!row.projectId) return false;
      return (await this.frameRole(actor, row.projectId)) !== 'hidden';
    }
    if (row.level === 'type_default') {
      if (!row.typeId) return false;
      const type = await this.catalog.typeById(row.typeId);
      if (type) {
        if (type.archivedAt) return false;
        if (actor.permissions.includes(Permission.WORKFLOW_MANAGE)) return true;
        if (!this.catalog.isTypeVisibleFor) return false;
        return this.catalog.isTypeVisibleFor(type.id, actor.id);
      }
      return Boolean(await this.projects.isProjectTypeActive?.(row.typeId));
    }
    return false;
  }

  private async assertCanWrite(
    user: AuthUser,
    body: CreateSavedViewBody,
    level: ReturnType<typeof resolveLevel>,
  ): Promise<void> {
    if (body.scope.kind === 'journal') {
      if (level === 'company') await this.assertSystemAdmin(user);
      return;
    }
    if (body.scope.kind === 'registry') {
      if (
        !this.registries ||
        !(await this.registries.canViewRegistry(body.scope.registryId, user))
      ) {
        throw DomainException.notFound('Registry not found');
      }
      return;
    }
    if (body.scope.kind === 'type_default') {
      this.assertWorkflowManage(user);
      return;
    }
    const role = await this.frameRole(user, body.scope.projectId);
    if (role === 'hidden') throw DomainException.notFound('Project not found');
    const need: FrameRole[] = level === 'project' ? ['management'] : ['management', 'member'];
    if (!need.includes(role)) {
      throw DomainException.forbidden('Only project management can manage shared views');
    }
  }

  private async rowForWrite(user: AuthUser, id: string): Promise<SavedViewRow> {
    const row = await this.repo.findById(id);
    if (!row) throw DomainException.notFound('Saved view not found');
    if (row.level === 'company') {
      await this.assertSystemAdmin(user);
      return row;
    }
    if (row.level === 'personal') {
      if (row.ownerId !== user.id) throw DomainException.notFound('Saved view not found');
      return row;
    }
    if (row.level === 'type_default') {
      this.assertWorkflowManage(user);
      return row;
    }
    const role = await this.frameRole(user, row.projectId!);
    if (role === 'hidden') throw DomainException.notFound('Saved view not found');
    if (role !== 'management') {
      throw DomainException.forbidden('Only project management can manage shared views');
    }
    return row;
  }

  private async assertSystemAdmin(user: AuthUser): Promise<void> {
    if (!this.roles) {
      throw DomainException.forbidden('System administrator role required');
    }
    const roleList = await this.roles.effectiveRoles(user.id);
    if (!roleList.some((r) => r.code === SystemRole.ADMIN)) {
      throw DomainException.forbidden('Only system administrator can manage company filters');
    }
  }

  private async frameRole(
    user: { id: string; permissions: readonly string[] },
    projectId: string,
  ): Promise<FrameRole> {
    const [roles, scope] = await Promise.all([
      this.projects.rolesIn(user.id, [projectId]),
      this.projects.freshViewScopeFor({ id: user.id, permissions: user.permissions }),
    ]);
    if (!scope.visibleProjectIds.includes(projectId)) return 'hidden';
    const mine = roles[projectId] ?? [];
    if (
      mine.some((role) => role === 'manager' || role === 'assistant') ||
      user.permissions.includes(Permission.PROJECT_MANAGE)
    ) {
      return 'management';
    }
    return mine.length > 0 ? 'member' : 'visible';
  }

  private assertWorkflowManage(user: AuthUser): void {
    if (!user.permissions.includes(Permission.WORKFLOW_MANAGE)) {
      throw new DomainException(ErrorCode.FORBIDDEN, 'Workflow management permission required');
    }
  }

  private async creatableTypeDefaults(projectId: string, userId: string) {
    const candidates = await this.repo.allTypeDefaults();
    const projectType = await this.projects.projectTypeOf(projectId);
    const allowed: typeof candidates = [];
    for (const row of candidates) {
      if (row.typeId === null) continue;
      const type = await this.catalog.typeById(row.typeId);
      if (!type || type.archivedAt) continue;
      if (
        this.catalog.isTypeVisibleFor &&
        !(await this.catalog.isTypeVisibleFor(type.id, userId))
      ) {
        continue;
      }
      const creation = normalizeTypeConfig(type.config).creation;
      if (creation.withoutProject) continue;
      if (projectType && creation.excludedProjectTypeIds.includes(projectType.id)) continue;
      allowed.push(row);
    }
    return allowed;
  }
}
