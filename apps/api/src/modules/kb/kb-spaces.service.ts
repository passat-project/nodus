import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  KB_EVENTS,
  Permission,
  type CreateKbSpaceInput,
  type KbSpaceAccessRuleInput,
  type KbSpaceDetail,
  type KbSpaceListResponse,
  type ListKbSpacesQuery,
  type UpdateKbSpaceAccessInput,
  type UpdateKbSpaceInput,
} from '@nodus/contracts';

import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../core/ports/org-structure.port.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import { Prisma } from '../../generated/prisma/client.js';
import { KbAccessService, type KbActor } from './kb-access.service.js';
import {
  allocateUniqueKbSpaceSlug,
  assertKbUserExists,
  deduplicateKbAccessRules,
  validateKbAccessSubjects,
} from './kb-space-access.helper.js';
import { KbSpacesMapper } from './kb-spaces.mapper.js';
import { KbSpacesRepository, type KbSpaceRow } from './kb-spaces.repository.js';

/**
 * Доменный сервис управления базами знаний (`KbSpace`) и связями с проектами (#1208).
 */
@Injectable()
export class KbSpacesService {
  constructor(
    private readonly repository: KbSpacesRepository,
    private readonly access: KbAccessService,
    private readonly mapper: KbSpacesMapper,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roles: RoleMembershipReader,
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
  ) {}

  /** Возвращает список доступных текущему пользователю баз знаний. */
  async listSpaces(actor: KbActor, query: ListKbSpacesQuery): Promise<KbSpaceListResponse> {
    const spaces = await this.repository.list({
      kind: query.kind,
      includeArchived: query.includeArchived,
    });
    const accessMap = await this.access.resolveSpacesAccess(spaces, actor);
    const visible = spaces.filter((space) => accessMap.get(space.id)?.canRead);
    const items = await this.mapper.toSummaries(visible, accessMap, actor);
    return { items };
  }

  /** Возвращает карточку одной базы знаний; при отсутствии прав отвечает 404. */
  async getSpace(actor: KbActor, spaceId: string): Promise<KbSpaceDetail> {
    const space = await this.repository.findById(spaceId);
    if (!space) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge base not found');
    const spaceAccess = await this.access.resolveSpaceAccess(space, actor, { fresh: true });
    this.access.assertSpaceReadable(spaceAccess);
    return this.mapper.toDetail(space, spaceAccess, actor);
  }

  /** Создаёт корпоративную или проектную (1-к-1 с проектом) базу знаний. */
  async createSpace(actor: KbActor, input: CreateKbSpaceInput): Promise<KbSpaceDetail> {
    let resolvedName = input.name ?? '';
    let readMode = input.readMode;
    let editMode = input.editMode;
    let projectId: string | null = null;
    let rules: KbSpaceAccessRuleInput[] = [];

    if (input.kind === 'corporate') {
      const canCreate =
        actor.permissions.includes(Permission.KB_SPACE_CREATE) ||
        actor.permissions.includes(Permission.KB_MANAGE_ALL);
      if (!canCreate) {
        throw new DomainException(
          ErrorCode.FORBIDDEN,
          'Missing permission to create knowledge base',
        );
      }
      rules = deduplicateKbAccessRules(input.accessRules ?? []);
      await validateKbAccessSubjects(rules, {
        roles: this.roles,
        org: this.org,
        users: this.users,
      });
    } else {
      projectId = input.projectId ?? null;
      if (!projectId) {
        throw new DomainException(ErrorCode.VALIDATION_FAILED, 'projectId is required');
      }
      const rights = await this.access.resolveProjectKbRights(projectId, actor, { fresh: true });
      if (!rights.visible) {
        throw new DomainException(ErrorCode.NOT_FOUND, 'Project not found');
      }
      if (rights.archived) {
        throw new DomainException(
          ErrorCode.KB_SPACE_READ_ONLY,
          'Project is archived; cannot create knowledge base',
        );
      }
      if (!rights.canManage) {
        throw new DomainException(
          ErrorCode.FORBIDDEN,
          'No permission to create project knowledge base',
        );
      }
      resolvedName = resolvedName || `База знаний: ${rights.projectName ?? 'Проект'}`;
      readMode = 'all';
      editMode = 'restricted';
    }

    const curatorId = input.curatorId !== undefined ? input.curatorId : actor.id;
    if (curatorId) await assertKbUserExists(this.users, curatorId);

    const created = await this.runCreateTransaction(actor, {
      kind: input.kind,
      projectId,
      name: resolvedName,
      description: input.description,
      icon: input.icon,
      tone: input.tone,
      readMode,
      editMode,
      projectEditMode: input.projectEditMode,
      curatorId,
      rules,
    });

    const spaceAccess = await this.access.resolveSpaceAccess(created, actor, { fresh: true });
    return this.mapper.toDetail(created, spaceAccess, actor);
  }

  /** Обновляет название, описание, оформление, куратора или режим правки проектной базы. */
  async updateSpace(
    actor: KbActor,
    spaceId: string,
    input: UpdateKbSpaceInput,
  ): Promise<KbSpaceDetail> {
    const existing = await this.repository.findById(spaceId);
    if (!existing) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge base not found');
    const spaceAccess = await this.access.resolveSpaceAccess(existing, actor, { fresh: true });
    this.access.assertSpaceManageable(spaceAccess);

    if (input.curatorId) await assertKbUserExists(this.users, input.curatorId);

    const updated = await this.txRunner.run(async (tx) => {
      const row = await this.repository.update(tx, spaceId, {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.icon !== undefined ? { icon: input.icon } : {}),
        ...(input.tone !== undefined ? { tone: input.tone } : {}),
        ...(input.projectEditMode !== undefined && existing.kind === 'project'
          ? { projectEditMode: input.projectEditMode }
          : {}),
        ...(input.curatorId !== undefined ? { curatorId: input.curatorId } : {}),
      });
      const updatedFields = Object.keys(input).filter(
        (key) => input[key as keyof UpdateKbSpaceInput] !== undefined,
      );
      await this.eventBus.emit(
        tx,
        KB_EVENTS.SPACE_UPDATED,
        { spaceId: row.id, projectId: row.projectId, fields: updatedFields },
        { actorId: actor.id, aggregateType: 'kb_space', aggregateId: row.id },
      );
      return row;
    });

    const freshAccess = await this.access.resolveSpaceAccess(updated, actor, { fresh: true });
    return this.mapper.toDetail(updated, freshAccess, actor);
  }

  /** Атомарно обновляет матрицу доступа корпоративной базы знаний. */
  async replaceAccess(
    actor: KbActor,
    spaceId: string,
    input: UpdateKbSpaceAccessInput,
  ): Promise<KbSpaceDetail> {
    const existing = await this.repository.findById(spaceId);
    if (!existing) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge base not found');
    const spaceAccess = await this.access.resolveSpaceAccess(existing, actor, { fresh: true });
    this.access.assertSpaceManageable(spaceAccess);
    if (existing.kind !== 'corporate') {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Project knowledge base inherits visibility from project',
      );
    }

    const rules = deduplicateKbAccessRules(input.rules);
    await validateKbAccessSubjects(rules, {
      roles: this.roles,
      org: this.org,
      users: this.users,
    });

    const updated = await this.txRunner.run(async (tx) => {
      const locked = await this.repository.lockSpace(tx, spaceId);
      if (!locked) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge base not found');
      const row = await this.repository.replaceAccessRules(
        tx,
        spaceId,
        input.readMode,
        input.editMode,
        rules,
      );
      await this.eventBus.emit(
        tx,
        KB_EVENTS.SPACE_ACCESS_CHANGED,
        { spaceId: row.id },
        { actorId: actor.id, aggregateType: 'kb_space', aggregateId: row.id },
      );
      return row;
    });

    const freshAccess = await this.access.resolveSpaceAccess(updated, actor, { fresh: true });
    return this.mapper.toDetail(updated, freshAccess, actor);
  }

  /** Переводит базу знаний в архив (снимает её статьи из единого поиска). */
  async archiveSpace(actor: KbActor, spaceId: string): Promise<KbSpaceDetail> {
    return this.setArchived(actor, spaceId, true);
  }

  /** Восстанавливает базу знаний из архива (возвращает статьи в единый поиск). */
  async restoreSpace(actor: KbActor, spaceId: string): Promise<KbSpaceDetail> {
    return this.setArchived(actor, spaceId, false);
  }

  /** Общая логика архивации/восстановления базы знаний с outbox-событием. */
  private async setArchived(
    actor: KbActor,
    spaceId: string,
    archive: boolean,
  ): Promise<KbSpaceDetail> {
    const existing = await this.repository.findById(spaceId);
    if (!existing) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge base not found');
    const spaceAccess = await this.access.resolveSpaceAccess(existing, actor, { fresh: true });
    this.access.assertSpaceManageable(spaceAccess, { allowArchived: !archive });

    const updated = await this.txRunner.run(async (tx) => {
      const row = await this.repository.update(tx, spaceId, {
        archivedAt: archive ? new Date() : null,
      });
      await this.eventBus.emit(
        tx,
        archive ? KB_EVENTS.SPACE_ARCHIVED : KB_EVENTS.SPACE_RESTORED,
        { spaceId: row.id, projectId: row.projectId },
        { actorId: actor.id, aggregateType: 'kb_space', aggregateId: row.id },
      );
      return row;
    });

    const freshAccess = await this.access.resolveSpaceAccess(updated, actor, { fresh: true });
    return this.mapper.toDetail(updated, freshAccess, actor);
  }

  /** Выполняет создание БЗ в транзакции с подбором уникального слага и обработкой P2002. */
  private async runCreateTransaction(
    actor: KbActor,
    data: {
      kind: 'corporate' | 'project';
      projectId: string | null;
      name: string;
      description: string;
      icon: string;
      tone: number;
      readMode: 'all' | 'restricted';
      editMode: 'all' | 'restricted';
      projectEditMode: 'participants' | 'managers';
      curatorId: string | null;
      rules: readonly KbSpaceAccessRuleInput[];
    },
  ): Promise<KbSpaceRow> {
    try {
      return await this.txRunner.run(async (tx) => {
        if (data.kind === 'project' && data.projectId) {
          const existing = await this.repository.findByProjectId(data.projectId, tx);
          if (existing) {
            throw new DomainException(
              ErrorCode.KB_PROJECT_SPACE_EXISTS,
              'Project already has a knowledge base',
            );
          }
        }
        const slug = await allocateUniqueKbSpaceSlug(
          data.kind,
          data.name,
          data.projectId,
          (candidate) => this.repository.slugExists(candidate, tx),
        );
        const row = await this.repository.create(tx, {
          ...data,
          slug,
          createdById: actor.id,
        });
        await this.eventBus.emit(
          tx,
          KB_EVENTS.SPACE_CREATED,
          { spaceId: row.id, projectId: row.projectId },
          { actorId: actor.id, aggregateType: 'kb_space', aggregateId: row.id },
        );
        return row;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002' &&
        data.kind === 'project'
      ) {
        throw new DomainException(
          ErrorCode.KB_PROJECT_SPACE_EXISTS,
          'Project already has a knowledge base',
        );
      }
      throw error;
    }
  }
}
