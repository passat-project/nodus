import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  effectiveFilterTree,
  ErrorCode,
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
  assertCanWriteSavedView,
  assertLockedSavedViewWrite,
  assertSavedViewRowForWrite,
  assertSavedViewSystemAdmin,
  assertWorkflowManage,
  canViewSavedViewRow,
  savedViewFrameRole,
  type SavedViewAccessDeps,
} from './saved-views-access.helper.js';
import {
  creatableSavedViewTypeDefaults,
  emitCompanyFiltersChanged,
  listSavedViewCatalog,
  listSavedViewsForWorkspace,
  validateSavedViewScope,
} from './saved-views-catalog.helper.js';
import {
  resolveLevel,
  savedViewDto,
  SavedViewsRepository,
  type SavedViewRow,
} from './saved-views.repository.js';

/**
 * Единый сервис сохранённых фильтров списков (#435, #1319):
 * четыре уровня (`personal`, `project`, `type_default`, `company`) и четыре рамки
 * (`journal`, `project`, `type_default`, `registry`).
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

  /** Зависимости для делегирования проверок доступа и видимости. */
  private accessDeps(): SavedViewAccessDeps {
    return {
      repo: this.repo,
      projects: this.projects,
      catalog: this.catalog,
      registries: this.registries,
      roles: this.roles,
    };
  }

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
    await assertCanWriteSavedView(this.accessDeps(), user, body, level);

    const runCreate = async (tx?: Parameters<SavedViewsRepository['create']>[3]) => {
      const row = tx
        ? await this.repo.create(body, level, user.id, tx)
        : await this.repo.create(body, level, user.id);
      if (level === 'company') {
        const viewKey =
          body.scope.kind === 'journal' ? (body.scope.viewKey ?? body.entity) : body.entity;
        await emitCompanyFiltersChanged(this.events, tx, viewKey, body.entity, user.id);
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
      return listSavedViewCatalog(this.repo, this.catalog, this.projects, user, frame.entity);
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
      assertWorkflowManage(user);
      return (await this.repo.typeDefaults([frame.typeId])).map(savedViewDto);
    }
    if (frame.kind === 'registry') {
      if (!this.registries || !(await this.registries.canViewRegistry(frame.registryId, user))) {
        throw DomainException.notFound('Registry not found');
      }
      return (await this.repo.personalInRegistry(user.id, frame.registryId)).map(savedViewDto);
    }
    const role = await savedViewFrameRole(this.accessDeps(), user, frame.projectId);
    if (role === 'hidden') throw DomainException.notFound('Project not found');
    const [shared, personal, typeDefaults] = await Promise.all([
      this.repo.projectOf(frame.projectId),
      this.repo.personalInProject(user.id, frame.projectId),
      creatableSavedViewTypeDefaults(
        this.repo,
        this.catalog,
        this.projects,
        frame.projectId,
        user.id,
      ),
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
  listForWorkspace(user: AuthUser, query: ViewsWorkspaceQuery): Promise<SavedView[]> {
    return listSavedViewsForWorkspace(this.accessDeps(), user, query);
  }

  async update(user: AuthUser, id: string, patch: UpdateSavedViewBody): Promise<SavedView> {
    // Все чтения прав (БД-порты) выполняем ДО транзакции, чтобы не занимать 2+ соединений пула внутри `tx`.
    const pre = await this.repo.findById(id);
    if (!pre) throw DomainException.notFound('Saved view not found');
    await assertSavedViewRowForWrite(this.accessDeps(), user, pre);

    let isAdmin = pre.level === 'company';
    if (patch.level !== undefined && patch.level !== pre.level) {
      if (
        pre.scopeKind !== 'journal' ||
        (patch.level !== 'personal' && patch.level !== 'company')
      ) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Level transition is only allowed between personal and company in journal scope',
          { scope: pre.scopeKind, from: pre.level, to: patch.level },
          422,
        );
      }
      if (!isAdmin) {
        await assertSavedViewSystemAdmin(this.roles, user);
        isAdmin = true;
      }
    }

    const runUpdate = async (tx?: Parameters<SavedViewsRepository['update']>[4]) => {
      // Блокируем строку и синхронно перепроверяем `locked` без обращений к пулу мимо `tx` (TOCTOU).
      const locked =
        tx && typeof this.repo.lockById === 'function'
          ? await this.repo.lockById(id, tx, 'update')
          : pre;
      if (!locked) throw DomainException.notFound('Saved view not found');
      assertLockedSavedViewWrite(pre, locked, user.id, isAdmin);

      let nextLevel: { level: 'personal' | 'company'; ownerId: string | null } | undefined;
      const demotingFromCompany =
        locked.level === 'company' && patch.level !== undefined && patch.level !== 'company';
      const promotingToCompany = locked.level !== 'company' && patch.level === 'company';

      if (patch.level !== undefined && patch.level !== locked.level) {
        if (
          locked.scopeKind !== 'journal' ||
          (patch.level !== 'personal' && patch.level !== 'company')
        ) {
          throw new DomainException(
            ErrorCode.VALIDATION_FAILED,
            'Level transition is only allowed between personal and company in journal scope',
            { scope: locked.scopeKind, from: locked.level, to: patch.level },
            422,
          );
        }
        if (!isAdmin) {
          throw DomainException.forbidden('Only system administrator can manage company filters');
        }
        nextLevel =
          patch.level === 'company'
            ? { level: 'company', ownerId: null }
            : { level: 'personal', ownerId: user.id };
      }

      const touchesCompany =
        locked.level === 'company' || promotingToCompany || demotingFromCompany;
      if (demotingFromCompany && this.defaultsRepo && tx) {
        await this.defaultsRepo.clearViewReferences(tx, locked.id, user.id);
      }
      const updated = await this.repo.update(locked.id, locked, patch, nextLevel, tx);
      if (touchesCompany) {
        await emitCompanyFiltersChanged(
          this.events,
          tx,
          locked.viewKey ?? locked.entity,
          locked.entity as ListEntity,
          user.id,
        );
      }
      return updated;
    };

    const updated = this.txRunner
      ? await this.txRunner.run((tx) => runUpdate(tx))
      : await runUpdate();
    return savedViewDto(updated);
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    const pre = await this.repo.findById(id);
    if (!pre) throw DomainException.notFound('Saved view not found');
    await assertSavedViewRowForWrite(this.accessDeps(), user, pre);
    const isAdmin = pre.level === 'company';

    const runRemove = async (tx?: Parameters<SavedViewsRepository['remove']>[1]) => {
      // Порядок блокировок (§6.5): сначала `saved_views FOR UPDATE`, затем синхронная сверка `locked`.
      const locked =
        tx && typeof this.repo.lockById === 'function'
          ? await this.repo.lockById(id, tx, 'update')
          : pre;
      if (!locked) throw DomainException.notFound('Saved view not found');
      assertLockedSavedViewWrite(pre, locked, user.id, isAdmin);
      if (this.defaultsRepo && tx) {
        await this.defaultsRepo.clearViewReferences(tx, locked.id);
      }
      await this.repo.remove(locked.id, tx);
      if (locked.level === 'company') {
        await emitCompanyFiltersChanged(
          this.events,
          tx,
          locked.viewKey ?? locked.entity,
          locked.entity as ListEntity,
          user.id,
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
    if (!row || !(await canViewSavedViewRow(this.accessDeps(), user, row))) {
      throw DomainException.notFound('Saved view not found');
    }
    return savedViewDto(row);
  }

  /** Проверка видимости уже загруженной/залоченной строки фильтра (для защиты от TOCTOU). */
  canViewRow(
    actor: { id: string; permissions: readonly string[] },
    row: SavedViewRow,
  ): Promise<boolean> {
    return canViewSavedViewRow(this.accessDeps(), actor, row);
  }

  /** Проверка видимости сохранённого фильтра по id (без оракула, #637). */
  async canViewById(
    actor: { id: string; permissions: readonly string[] },
    id: string,
  ): Promise<boolean> {
    const row = await this.repo.findById(id);
    if (!row) return false;
    return canViewSavedViewRow(this.accessDeps(), actor, row);
  }

  /** Резолв `?viewId=<uuid>` в дерево условий для списков и экспорта (#1319). */
  async resolveFilterTree(
    viewId: string,
    entity: ListEntity,
    actor: AuthUser,
    scopeCtx?: SavedViewScopeContext,
  ): Promise<FilterGroup> {
    const row = await this.repo.findById(viewId);
    if (!row || !(await canViewSavedViewRow(this.accessDeps(), actor, row))) {
      throw DomainException.notFound('Saved view not found');
    }
    validateSavedViewScope(row, viewId, entity, scopeCtx);
    return effectiveFilterTree(savedViewDto(row));
  }
}
