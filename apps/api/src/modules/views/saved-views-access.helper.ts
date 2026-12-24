import {
  ErrorCode,
  Permission,
  SystemRole,
  type AuthUser,
  type CreateSavedViewBody,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import type { RoleMembershipReader } from '../../core/ports/role-membership.port.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import type { RegistryReader } from '../registries/ports/registry-reader.port.js';
import type { ProcessCatalogReader } from '../workflows/ports/process-catalog-reader.port.js';
import { resolveLevel, SavedViewsRepository, type SavedViewRow } from './saved-views.repository.js';

/** Чем является пользователь для рамки проекта. */
export type FrameRole = 'management' | 'member' | 'visible' | 'hidden';

/** Зависимости проверок прав и видимости сохранённых фильтров. */
export interface SavedViewAccessDeps {
  repo: SavedViewsRepository;
  projects: ProjectReader;
  catalog: ProcessCatalogReader;
  registries?: RegistryReader;
  roles?: RoleMembershipReader;
}

/** Определяет роль пользователя в проекте относительно рамок сохранённых фильтров. */
export async function savedViewFrameRole(
  deps: SavedViewAccessDeps,
  user: { id: string; permissions: readonly string[] },
  projectId: string,
): Promise<FrameRole> {
  const [roles, scope] = await Promise.all([
    deps.projects.rolesIn(user.id, [projectId]),
    deps.projects.freshViewScopeFor({ id: user.id, permissions: user.permissions }),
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

/** Проверяет наличие системной роли администратора для управления фильтрами компании. */
export async function assertSavedViewSystemAdmin(
  roles: RoleMembershipReader | undefined,
  user: AuthUser,
): Promise<void> {
  if (!roles) {
    throw DomainException.forbidden('System administrator role required');
  }
  // На привилегированных операциях с корпоративными фильтрами обходим 30-с кэш ролей (W17-28).
  const roleList = await roles.effectiveRoles(user.id, undefined, { fresh: true });
  if (!roleList.some((r) => r.code === SystemRole.ADMIN)) {
    throw DomainException.forbidden('Only system administrator can manage company filters');
  }
}

/** Проверяет право `workflow.manage` для управления фильтрами типов. */
export function assertWorkflowManage(user: AuthUser): void {
  if (!user.permissions.includes(Permission.WORKFLOW_MANAGE)) {
    throw new DomainException(ErrorCode.FORBIDDEN, 'Workflow management permission required');
  }
}

/** Единая проверка видимости строки `saved_views` без оракула (I8, fail-closed). */
export async function canViewSavedViewRow(
  deps: SavedViewAccessDeps,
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
      return row.projectId
        ? (await savedViewFrameRole(deps, actor, row.projectId)) !== 'hidden'
        : false;
    }
    if (row.scopeKind === 'registry') {
      return Boolean(
        row.registryId &&
        deps.registries &&
        (await deps.registries.canViewRegistry(row.registryId, actor)),
      );
    }
    return false;
  }
  if (row.level === 'project') {
    if (!row.projectId) return false;
    return (await savedViewFrameRole(deps, actor, row.projectId)) !== 'hidden';
  }
  if (row.level === 'type_default') {
    if (!row.typeId) return false;
    const type = await deps.catalog.typeById(row.typeId);
    if (type) {
      if (type.archivedAt) return false;
      if (actor.permissions.includes(Permission.WORKFLOW_MANAGE)) return true;
      if (!deps.catalog.isTypeVisibleFor) return false;
      return deps.catalog.isTypeVisibleFor(type.id, actor.id);
    }
    return Boolean(await deps.projects.isProjectTypeActive?.(row.typeId));
  }
  return false;
}

/** Проверяет право создания сохранённого фильтра в указанной рамке и уровне. */
export async function assertCanWriteSavedView(
  deps: SavedViewAccessDeps,
  user: AuthUser,
  body: CreateSavedViewBody,
  level: ReturnType<typeof resolveLevel>,
): Promise<void> {
  if (body.scope.kind === 'journal') {
    if (level === 'company') await assertSavedViewSystemAdmin(deps.roles, user);
    return;
  }
  if (body.scope.kind === 'registry') {
    if (!deps.registries || !(await deps.registries.canViewRegistry(body.scope.registryId, user))) {
      throw DomainException.notFound('Registry not found');
    }
    return;
  }
  if (body.scope.kind === 'type_default') {
    assertWorkflowManage(user);
    return;
  }
  const role = await savedViewFrameRole(deps, user, body.scope.projectId);
  if (role === 'hidden') throw DomainException.notFound('Project not found');
  const need: FrameRole[] = level === 'project' ? ['management'] : ['management', 'member'];
  if (!need.includes(role)) {
    throw DomainException.forbidden('Only project management can manage shared views');
  }
}

/** Проверяет право редактирования/удаления для уже загруженной (вкл. залоченной) строки `saved_views`. */
export async function assertSavedViewRowForWrite(
  deps: SavedViewAccessDeps,
  user: AuthUser,
  row: SavedViewRow,
): Promise<SavedViewRow> {
  if (row.level === 'company') {
    await assertSavedViewSystemAdmin(deps.roles, user);
    return row;
  }
  if (row.level === 'personal') {
    // Проверяем не только владельца, но и текущий доступ к рамке проекта/реестра (I8, без оракула).
    if (!(await canViewSavedViewRow(deps, user, row))) {
      throw DomainException.notFound('Saved view not found');
    }
    return row;
  }
  if (row.level === 'type_default') {
    assertWorkflowManage(user);
    return row;
  }
  const role = await savedViewFrameRole(deps, user, row.projectId!);
  if (role === 'hidden') throw DomainException.notFound('Saved view not found');
  if (role !== 'management') {
    throw DomainException.forbidden('Only project management can manage shared views');
  }
  return row;
}

/**
 * Синхронная сверка залоченной строки `saved_views` внутри транзакции без БД-запросов мимо `tx`:
 * защищает от TOCTOU-гонки смены `level`/`ownerId` без удержания дополнительных соединений пула.
 */
export function assertLockedSavedViewWrite(
  pre: SavedViewRow,
  locked: SavedViewRow,
  userId: string,
  isSystemAdmin: boolean,
): void {
  const scopeChanged =
    locked.scopeKind !== pre.scopeKind ||
    locked.projectId !== pre.projectId ||
    locked.registryId !== pre.registryId ||
    locked.typeId !== pre.typeId;
  if (scopeChanged) {
    throw DomainException.notFound('Saved view not found');
  }
  if (locked.level === 'company' && !isSystemAdmin) {
    throw DomainException.forbidden('Only system administrator can manage company filters');
  }
  if (locked.level === 'personal' && locked.ownerId !== userId) {
    throw DomainException.notFound('Saved view not found');
  }
  if (locked.level !== pre.level && locked.level !== 'personal' && locked.level !== 'company') {
    throw DomainException.notFound('Saved view not found');
  }
}

/** Загружает сохранённый фильтр и проверяет право его редактирования/удаления. */
export async function assertSavedViewForWrite(
  deps: SavedViewAccessDeps,
  user: AuthUser,
  id: string,
): Promise<SavedViewRow> {
  const row = await deps.repo.findById(id);
  if (!row) throw DomainException.notFound('Saved view not found');
  return assertSavedViewRowForWrite(deps, user, row);
}
