import { Injectable } from '@nestjs/common';
import {
  DIRECTORY_EVENTS,
  ErrorCode,
  type AuthUser,
  type CreateDepartmentDto,
  type DepartmentNode,
  type OrgUnitKind,
  type ReorderDepartmentsDto,
  type UpdateDepartmentDto,
} from '@nodus/contracts';

import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { RoleAssignmentGuard } from './role-assignment-guard.service.js';
import { ReferenceGuard } from './reference-guard.service.js';
import { deleteDepartmentWithTransfer } from './departments-delete.js';
import { reorderDepartments } from './departments-reorder.js';
import { DepartmentsRepository, type DepartmentRow } from './departments.repository.js';
import { deputyIdsOf, toNode, uniqueIds } from './departments.node.js';
import {
  assertCreateDepartmentDepth,
  assertMoveDepartmentDepth,
  collectDepartmentEscalationSnapshot,
  emitMovedDepartmentAccessChanged,
  resolveMoveParentChain,
} from './departments-tree-policy.js';
import {
  assertNotDetachedToRoot,
  assertSingleManagementRoot,
  isManagementRoot,
} from './departments-root-policy.js';
import { ManagerDerivationService } from './manager-derivation.service.js';
import { RoleAudienceRepository } from './role-audience.repository.js';
import { UsersRepository } from './users.repository.js';
import {
  assertDistinctLeaders,
  clearDeputiesElsewhere,
  clearHeadElsewhere,
  transferLeaders,
  withHeadConflict,
  type LeadersDeps,
} from './departments-leaders.js';

/**
 * Оргструктура: дерево подразделений (управленческое и юридическое).
 * Узел — руководитель (head) и заместители (deputies, #817; их несколько).
 * Перенос подразделения меняет роли сотрудников поддерева — под bind #490.
 */
@Injectable()
export class DepartmentsService {
  constructor(
    private readonly departments: DepartmentsRepository,
    private readonly users: UsersRepository,
    private readonly guard: RoleAssignmentGuard,
    private readonly references: ReferenceGuard,
    private readonly tx: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly audience: RoleAudienceRepository,
    private readonly managers: ManagerDerivationService,
  ) {}

  /** Дерево: корни — parentId null; сортировка sortOrder+name на каждом уровне. */
  async getTree(kind: OrgUnitKind): Promise<DepartmentNode[]> {
    const rows = await this.departments.findAllByKind(kind);
    const byParent = new Map<string | null, DepartmentRow[]>();
    for (const row of rows) {
      const list = byParent.get(row.parentId) ?? [];
      list.push(row);
      byParent.set(row.parentId, list);
    }
    const build = (parentId: string | null): DepartmentNode[] =>
      (byParent.get(parentId) ?? []).map((row) => toNode(row, build(row.id)));
    return build(null);
  }

  async getById(id: string): Promise<DepartmentNode> {
    const row = await this.departments.findById(id.toLowerCase());
    if (!row) {
      throw DomainException.notFound('Department not found');
    }
    return toNode(row, []);
  }

  async create(dto: CreateDepartmentDto, actor: AuthUser): Promise<DepartmentNode> {
    const parentId = dto.parentId?.toLowerCase() ?? null;
    const headId = dto.headId?.toLowerCase() ?? null;
    const deputies = uniqueIds(dto.deputyIds);
    // #946/#817: глава и заместители — разные люди (одно место — одна роль).
    assertDistinctLeaders(headId, deputies);
    if (parentId) {
      await this.ensureExists(parentId);
    }
    return this.tx.run(async (tx) => {
      // #946/#1028/W9-01: создание дочернего узла, management-корня и назначение лидеров
      // сериализуются advisory-локом дерева (проверка глубины и уникальности главы).
      if (
        isManagementRoot(dto.kind, parentId) ||
        parentId !== null ||
        headId ||
        deputies.length > 0
      ) {
        await this.departments.lockTree(tx);
      }
      if (parentId) {
        await this.departments.lockForUpdate(parentId, tx);
      }
      await this.references.ensureActiveUser(headId, 'headId', tx);
      await this.references.ensureActiveUsers(deputies, 'deputyIds', tx);
      await this.references.ensureDepartment(parentId, dto.kind, 'parentId', tx);
      if (parentId) {
        await assertCreateDepartmentDepth(this.departments, parentId, tx);
      }
      if (isManagementRoot(dto.kind, parentId)) {
        await assertSingleManagementRoot(dto.kind, () =>
          this.departments.countRoots('management', tx),
        );
      }
      // W9-06: порядок замков DAG `tree → department → adminRole → user` до мутации лидеров.
      if (dto.kind === 'management' && (headId || deputies.length > 0)) {
        await this.guard.lockAdminRole(tx);
      }
      const fields = { ...dto, parentId, headId };
      delete (fields as { deputyIds?: unknown }).deputyIds;
      if (headId) {
        await clearHeadElsewhere(this.leaderDeps(), null, headId, actor, tx);
      }
      const created = await withHeadConflict(() =>
        this.departments.create(fields as typeof dto, tx),
      );
      if (created.kind === 'management') {
        await transferLeaders(this.leaderDeps(), created.id, headId, deputies, actor, tx);
      }
      if (deputies.length > 0) {
        await clearDeputiesElsewhere(this.leaderDeps(), created.id, deputies, actor, tx);
        await this.departments.setDeputies(created.id, deputies, tx);
      }
      const row =
        deputies.length > 0
          ? ((await this.departments.findById(created.id, tx)) ?? created)
          : created;
      await this.eventBus.emit(
        tx,
        DIRECTORY_EVENTS.DEPARTMENT_CREATED,
        { departmentId: created.id, kind: created.kind, deputyIds: deputies },
        { actorId: actor.id, aggregateType: 'department', aggregateId: created.id },
      );
      return toNode(row, []);
    });
  }

  async update(id: string, dto: UpdateDepartmentDto, actor: AuthUser): Promise<DepartmentNode> {
    const deptId = id.toLowerCase();
    const parentId = dto.parentId === undefined ? undefined : (dto.parentId?.toLowerCase() ?? null);
    const headId = dto.headId === undefined ? undefined : (dto.headId?.toLowerCase() ?? null);
    const normalizedDto: UpdateDepartmentDto = {
      ...dto,
      ...(parentId !== undefined ? { parentId } : {}),
      ...(headId !== undefined ? { headId } : {}),
    };
    return this.tx.run(async (tx) => {
      if (parentId === null) {
        const node = await this.departments.findById(deptId, tx);
        if (!node) {
          throw DomainException.notFound('Department not found');
        }
        assertNotDetachedToRoot(node, deptId);
      }
      if (parentId !== undefined || headId !== undefined || dto.deputyIds !== undefined) {
        await this.departments.lockTree(tx);
      }
      const current = await this.departments.findById(deptId, tx);
      if (!current) {
        throw DomainException.notFound('Department not found');
      }
      if (parentId === null) {
        assertNotDetachedToRoot(current, deptId);
      }
      const newParentChain = await resolveMoveParentChain(this.departments, deptId, parentId, tx);
      await this.references.ensureActiveUser(headId, 'headId', tx);
      await this.references.ensureDepartment(parentId, current.kind, 'parentId', tx);
      if (!(await this.departments.lockForUpdate(deptId, tx))) {
        throw DomainException.notFound('Department not found');
      }
      const locked = (await this.departments.findById(deptId, tx)) ?? current;
      if (parentId !== undefined && parentId !== null && parentId !== locked.parentId) {
        await assertMoveDepartmentDepth(this.departments, deptId, parentId, newParentChain, tx);
      }
      const nextDeputies = dto.deputyIds === undefined ? null : uniqueIds(dto.deputyIds);
      if (nextDeputies !== null) {
        const currentIds = new Set(deputyIdsOf(locked));
        await this.references.ensureActiveUsers(
          nextDeputies.filter((deputyId) => !currentIds.has(deputyId)),
          'deputyIds',
          tx,
        );
      }
      if (
        !locked.isActive &&
        (headId != null || (nextDeputies !== null && nextDeputies.length > 0))
      ) {
        throw new DomainException(ErrorCode.CONFLICT, 'Department is archived', {
          departmentId: deptId,
          reason: 'archived',
        });
      }
      assertDistinctLeaders(
        headId !== undefined ? headId : locked.headId,
        nextDeputies ?? deputyIdsOf(locked),
      );
      const snapshot = await collectDepartmentEscalationSnapshot(
        { departments: this.departments, users: this.users, guard: this.guard },
        deptId,
        locked,
        normalizedDto,
        tx,
      );
      // W9-06: порядок замков DAG `tree → department → adminRole → user` до мутации лидеров/пользователей.
      if (
        locked.kind === 'management' &&
        (parentId !== undefined || headId !== undefined || dto.deputyIds !== undefined)
      ) {
        await this.guard.lockAdminRole(tx);
      }
      const oldParentId = locked.parentId;
      const fields: Omit<UpdateDepartmentDto, 'deputyIds'> & { layoutColumn?: null } = {
        ...normalizedDto,
      };
      delete (fields as { deputyIds?: unknown }).deputyIds;
      if (parentId !== undefined && parentId !== oldParentId) {
        fields.layoutColumn = null;
      }
      if (headId) {
        await clearHeadElsewhere(this.leaderDeps(), deptId, headId, actor, tx);
      }
      let updated = await withHeadConflict(() => this.departments.update(deptId, fields, tx));
      if (locked.kind === 'management') {
        await transferLeaders(this.leaderDeps(), deptId, headId, nextDeputies ?? [], actor, tx);
      }
      if (nextDeputies !== null) {
        await clearDeputiesElsewhere(this.leaderDeps(), deptId, nextDeputies, actor, tx);
        await this.departments.setDeputies(deptId, nextDeputies, tx);
        updated = (await this.departments.findById(deptId, tx)) ?? updated;
      }
      if (headId !== undefined || dto.deputyIds !== undefined || parentId !== undefined) {
        await this.managers.recomputeDepartments([deptId], tx);
      }
      if (snapshot !== null) {
        await this.guard.assertNoEscalationForUsers(
          actor,
          [...snapshot.beforeByIds.keys()],
          snapshot.beforeByIds,
          tx,
          { includeInactive: true },
        );
      }
      await this.eventBus.emit(
        tx,
        DIRECTORY_EVENTS.DEPARTMENT_UPDATED,
        { departmentId: deptId, changedFields: Object.keys(dto) },
        { actorId: actor.id, aggregateType: 'department', aggregateId: deptId },
      );
      if (snapshot !== null && snapshot.activeIds.length > 0) {
        await emitMovedDepartmentAccessChanged(
          { departments: this.departments, audience: this.audience, eventBus: this.eventBus },
          tx,
          oldParentId,
          newParentChain,
          snapshot.activeIds,
          actor.id,
        );
      }
      return toNode(updated, []);
    });
  }

  /** Пакетная перестановка порядка и колонок гребёнки среди прямых детей
   *  одного родителя (#1483); подчинённость и роли не затрагиваются. */
  async reorder(dto: ReorderDepartmentsDto, actor: AuthUser): Promise<void> {
    await this.tx.run((tx) =>
      reorderDepartments(dto, actor, tx, {
        departments: this.departments,
        eventBus: this.eventBus,
      }),
    );
  }

  /**
   * Жёсткое удаление подразделения с переносом (#881): дети и прямые
   * сотрудники (включая уволенных) уходят к родителю; роли удалённого узла
   * снимаются каскадом, активным сотрудникам поддерева отзываются access-токены.
   * Главная карточка (единственный management-корень) и legal-узлы не удаляются.
   * Порядок замков — `departments → users`, как в переводе сотрудника.
   */
  async delete(id: string, actor: AuthUser): Promise<void> {
    await this.tx.run(async (tx) => {
      // Дерево под advisory-локом: удаление сериализуется с переносами,
      // созданием детей и переводами сотрудников.
      await this.departments.lockTree(tx);
      await deleteDepartmentWithTransfer(id.toLowerCase(), actor, tx, {
        departments: this.departments,
        users: this.users,
        audience: this.audience,
        managers: this.managers,
        eventBus: this.eventBus,
        guard: this.guard,
      });
    });
  }

  private leaderDeps(): LeadersDeps {
    return {
      departments: this.departments,
      users: this.users,
      managers: this.managers,
      guard: this.guard,
      eventBus: this.eventBus,
    };
  }

  private async ensureExists(id: string): Promise<void> {
    if (!(await this.departments.findById(id))) {
      throw DomainException.notFound('Department not found');
    }
  }
}
