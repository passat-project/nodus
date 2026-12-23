import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  isFinalState,
  Permission,
  PROJECT_EVENTS,
  type AuthUser,
  type ProjectDetail,
} from '@nodus/contracts';

import type { Prisma } from '../../generated/prisma/client.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import { projectAudience } from './project-audience.js';
import { ProjectMembersService } from './project-members.service.js';
import { ProjectParticipantsRepository } from './project-participants.repository.js';
import { ProjectsRepository, type ProjectRow } from './projects.repository.js';
import { ProjectsQueryService } from './projects-query.service.js';
import { ProjectsService } from './projects.service.js';

/**
 * Статусные действия и передача руководства (#52): выделены из
 * ProjectsService (лимит ответственности файла). Завершение — метка,
 * архив — заморозка (создание задач — 422), возврат в работу — руководитель
 * или project.manage (Т6); передача — только действующий руководитель,
 * прежний без иных источников становится наблюдателем-создателем (Т5).
 */
@Injectable()
export class ProjectLifecycleService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly repo: ProjectsRepository,
    private readonly participantsRepo: ProjectParticipantsRepository,
    private readonly members: ProjectMembersService,
    private readonly queries: ProjectsQueryService,
    private readonly projects: ProjectsService,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
  ) {}

  /**
   * Отправка завершённого проекта в системный архив (#856):
   * разрешена только когда текущий статус маршрута итоговый (`isFinalState`)
   * и проект ещё не в архиве. Стадия маршрута и `completedAt` сохраняются,
   * выставляется `archivedAt` и производный `status = 'archived'`.
   */
  async archive(user: AuthUser, id: string): Promise<ProjectDetail> {
    await this.projects.loadForManage(user, id);
    await this.txRunner.run(async (tx) => {
      const fresh = await this.lockFresh(tx, id);
      await this.assertManagement(tx, user, fresh);
      if (fresh.archivedAt !== null) {
        throw new DomainException(
          ErrorCode.PROJECT_ALREADY_ARCHIVED,
          'Project is already archived',
        );
      }
      if (!isFinalState(fresh.systemState)) {
        throw new DomainException(
          ErrorCode.PROJECT_NOT_COMPLETED,
          'Only a completed project can be archived',
        );
      }
      await this.repo.update(tx, id, { archivedAt: new Date(), status: 'archived' });
      await this.eventBus.emit(
        tx,
        PROJECT_EVENTS.UPDATED,
        {
          projectId: id,
          fields: ['archivedAt'],
          status: 'archived',
          archived: true,
          audience: await projectAudience(this.participantsRepo, fresh, tx),
        },
        { actorId: user.id, aggregateType: 'project', aggregateId: id },
      );
    });
    return this.queries.detail(user, id);
  }

  /**
   * Возврат проекта из системного архива (#856):
   * доступен только руководителю проекта или обладателю `project.manage`.
   * Снимает `archivedAt` и восстанавливает производный `status` по текущей стадии
   * маршрута (`completed` / `active`), не меняя саму стадию маршрута.
   */
  async unarchive(user: AuthUser, id: string): Promise<ProjectDetail> {
    const { row } = await this.projects.loadForManage(user, id);
    if (row.managerId !== user.id && !user.permissions.includes(Permission.PROJECT_MANAGE)) {
      throw DomainException.forbidden('Only the manager can restore an archived project');
    }
    await this.txRunner.run(async (tx) => {
      const fresh = await this.lockFresh(tx, id);
      await this.assertManagement(tx, user, fresh);
      if (fresh.managerId !== user.id && !user.permissions.includes(Permission.PROJECT_MANAGE)) {
        throw DomainException.forbidden('Only the manager can restore an archived project');
      }
      if (fresh.archivedAt === null) {
        throw new DomainException(ErrorCode.PROJECT_NOT_ARCHIVED, 'Project is not archived');
      }
      const nextStatus = isFinalState(fresh.systemState) ? 'completed' : 'active';
      await this.repo.update(tx, id, { archivedAt: null, status: nextStatus });
      await this.eventBus.emit(
        tx,
        PROJECT_EVENTS.UPDATED,
        {
          projectId: id,
          fields: ['archivedAt'],
          status: nextStatus,
          archived: false,
          audience: await projectAudience(this.participantsRepo, fresh, tx),
        },
        { actorId: user.id, aggregateType: 'project', aggregateId: id },
      );
    });
    return this.queries.detail(user, id);
  }

  /** Передача руководства (Т5, #1794): действующий руководитель или `project.manage`;
   *  прежний руководитель без иных источников становится наблюдателем-создателем. */
  async transfer(user: AuthUser, id: string, managerId: string): Promise<ProjectDetail> {
    const { row } = await this.projects.loadForManage(user, id);
    const hasManagePerm = user.permissions.includes(Permission.PROJECT_MANAGE);
    if (row.managerId !== user.id && !hasManagePerm) {
      throw DomainException.forbidden('Only the manager or project admin can transfer management');
    }
    // Архив — заморозка: смена руководства — тоже правка поля проекта.
    if (row.status === 'archived' && !hasManagePerm) {
      throw DomainException.forbidden('Archived project fields are managed by project.manage');
    }
    if ((await this.profiles.filterActiveUserIds([managerId])).length === 0) {
      throw DomainException.notFound('User not found');
    }
    await this.txRunner.run(async (tx) => {
      // Права — по свежей строке под FOR UPDATE (#866, AUD-013): между
      // снимком и транзакцией руководство могли передать параллельно.
      const fresh = await this.lockFresh(tx, id);
      await this.assertManagement(tx, user, fresh);
      if (fresh.managerId !== user.id && !hasManagePerm) {
        throw DomainException.forbidden(
          'Only the manager or project admin can transfer management',
        );
      }
      if (fresh.status === 'archived' && !hasManagePerm) {
        throw DomainException.forbidden('Archived project fields are managed by project.manage');
      }
      const previousManagerId = fresh.managerId;
      if (previousManagerId === managerId) return;
      const assistantIds = (fresh.assistantIds as string[]).filter((aid) => aid !== managerId);
      await this.repo.update(tx, id, {
        managerId,
        assistantIds: assistantIds as Prisma.InputJsonValue,
      });
      // Прежний руководитель без иных источников — наблюдатель-создатель
      // (используем `previousManagerId`, а не `user.id`, т.к. передавать может админ, #1794).
      const rows = await this.participantsRepo.rowsOfProject(id, tx);
      if (!previousManagerKeepsRole(rows, previousManagerId)) {
        await this.participantsRepo.add(tx, [
          { projectId: id, userId: previousManagerId, source: 'observer', observerKind: 'creator' },
        ]);
      }
      await this.members.syncManagement(
        tx,
        id,
        { managerId, assistantIds },
        { extraChanged: [previousManagerId, managerId] },
      );
      await this.eventBus.emit(
        tx,
        PROJECT_EVENTS.UPDATED,
        {
          projectId: id,
          fields: ['managerId', 'assistantIds'],
          audience: [
            ...new Set([
              ...(await projectAudience(this.participantsRepo, fresh, tx)),
              managerId,
              previousManagerId,
              user.id,
            ]),
          ],
        },
        { actorId: user.id, aggregateType: 'project', aggregateId: id },
      );
    });
    return this.queries.detail(user, id);
  }

  /** Свежая строка проекта под `FOR UPDATE` — первым шагом транзакции, как в
   *  PATCH проекта (`ProjectsService.update`), чтобы порядок блокировок был
   *  единым: проект → участники/структура. */
  private async lockFresh(tx: TransactionClient, id: string): Promise<ProjectRow> {
    const locked = await this.repo.lockForUpdate(tx, id);
    if (!locked) throw DomainException.notFound('Project not found');
    const fresh = await this.repo.findById(id, tx);
    if (!fresh) throw DomainException.notFound('Project not found');
    return fresh;
  }

  /**
   * Права руководства и видимость секретного проекта по свежей строке под `FOR UPDATE`:
   * перевод `open → secret` между снимком и транзакцией не пропускает постороннего
   * к архивации, возврату или передаче руководства (симметрия с `ProjectsService.assertManageLocked`).
   */
  private async assertManagement(
    tx: TransactionClient,
    user: AuthUser,
    fresh: ProjectRow,
  ): Promise<void> {
    const assistantIds = Array.isArray(fresh.assistantIds) ? (fresh.assistantIds as string[]) : [];
    const isManagement = fresh.managerId === user.id || assistantIds.includes(user.id);
    if (
      fresh.visibility === 'secret' &&
      !isManagement &&
      !user.permissions.includes(Permission.PROJECT_VIEW_SECRET)
    ) {
      const rows = await this.participantsRepo.rowsOfProject(fresh.id, tx);
      if (!rows.some((p) => p.userId === user.id)) {
        throw DomainException.notFound('Project not found');
      }
    }
    if (!isManagement && !user.permissions.includes(Permission.PROJECT_MANAGE)) {
      throw DomainException.forbidden('Only project management can edit the project');
    }
  }
}

/** Прежний руководитель держит иной источник участия (помощник/задачи/...). */
function previousManagerKeepsRole(
  rows: readonly { userId: string; source: string }[],
  userId: string,
): boolean {
  return rows.some(
    (p) => p.userId === userId && ['assistant', 'task', 'member', 'observer'].includes(p.source),
  );
}
