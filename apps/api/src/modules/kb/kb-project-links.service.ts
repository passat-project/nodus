import { Injectable, Optional } from '@nestjs/common';
import { ErrorCode, KB_EVENTS, type KbProjectKnowledge } from '@nodus/contracts';

import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { KbAccessService, type KbActor } from './kb-access.service.js';
import { KbAudienceService } from './kb-audience.service.js';
import { KbSpacesMapper } from './kb-spaces.mapper.js';
import { KbSpacesRepository, type KbSpaceRow } from './kb-spaces.repository.js';

/**
 * Сервис вкладки «База знаний» в карточке проекта (#1208):
 * чтение собственной БЗ проекта и управление подключёнными корпоративными справочниками.
 */
@Injectable()
export class KbProjectLinksService {
  constructor(
    private readonly repository: KbSpacesRepository,
    private readonly access: KbAccessService,
    private readonly mapper: KbSpacesMapper,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Optional() private readonly audience?: KbAudienceService,
  ) {}

  /** Возвращает собственную БЗ проекта (1-к-1) и видимые пользователю подключённые справочники. */
  async getProjectKnowledge(actor: KbActor, projectId: string): Promise<KbProjectKnowledge> {
    // Без TTL-кэша: открытие вкладки БЗ только что созданного проекта не должно ждать 5с сброса scopeCache.
    const rights = await this.access.resolveProjectKbRights(projectId, actor, { fresh: true });
    if (!rights.visible) {
      throw new DomainException(ErrorCode.NOT_FOUND, 'Project not found');
    }

    const [ownRow, linkedRows] = await Promise.all([
      this.repository.findByProjectId(projectId),
      this.repository.findLinkedSpaces(projectId),
    ]);

    const allSpaces: KbSpaceRow[] = [...(ownRow ? [ownRow] : []), ...linkedRows];
    const accessMap = await this.access.resolveSpacesAccess(allSpaces, actor, { fresh: true });
    const visibleOwn = ownRow && accessMap.get(ownRow.id)?.canRead ? ownRow : null;
    const visibleLinked = linkedRows.filter((space) => accessMap.get(space.id)?.canRead);
    const summaries = await this.mapper.toSummaries(
      [...(visibleOwn ? [visibleOwn] : []), ...visibleLinked],
      accessMap,
      actor,
    );

    const ownSpace = visibleOwn ? (summaries[0] ?? null) : null;
    const linkedSpaces = visibleOwn ? summaries.slice(1) : summaries;

    return {
      projectId,
      canManageProjectKb: rights.canManage,
      projectArchived: rights.archived,
      ownSpace,
      linkedSpaces,
    };
  }

  /** Подключает корпоративную базу знаний как ярлык к проекту (без дублирования контента). */
  async linkProjectSpace(
    actor: KbActor,
    projectId: string,
    spaceId: string,
  ): Promise<KbProjectKnowledge> {
    const rights = await this.access.resolveProjectKbRights(projectId, actor, { fresh: true });
    if (!rights.visible) throw new DomainException(ErrorCode.NOT_FOUND, 'Project not found');
    if (rights.archived) {
      throw new DomainException(ErrorCode.KB_SPACE_READ_ONLY, 'Project is archived');
    }
    if (!rights.canManage) {
      throw new DomainException(ErrorCode.FORBIDDEN, 'No permission to manage project knowledge');
    }

    const space = await this.repository.findById(spaceId);
    if (!space || space.kind !== 'corporate' || space.archivedAt) {
      throw new DomainException(ErrorCode.NOT_FOUND, 'Corporate knowledge base not found');
    }
    const spaceAccess = await this.access.resolveSpaceAccess(space, actor, { fresh: true });
    this.access.assertSpaceReadable(spaceAccess);

    await this.txRunner.run(async (tx) => {
      await this.repository.upsertProjectLink(tx, projectId, spaceId, actor.id);
      const routing = (await this.audience?.forProjectLink(projectId, space, actor.id, tx)) ?? {};
      await this.eventBus.emit(
        tx,
        KB_EVENTS.SPACE_LINKED,
        { spaceId, projectId, ...routing },
        { actorId: actor.id, aggregateType: 'kb_space', aggregateId: spaceId },
      );
    });

    return this.getProjectKnowledge(actor, projectId);
  }

  /** Отключает корпоративную базу-ярлык от проекта без влияния на саму базу знаний. */
  async unlinkProjectSpace(actor: KbActor, projectId: string, spaceId: string): Promise<void> {
    const rights = await this.access.resolveProjectKbRights(projectId, actor, { fresh: true });
    if (!rights.visible) throw new DomainException(ErrorCode.NOT_FOUND, 'Project not found');
    if (rights.archived) {
      throw new DomainException(ErrorCode.KB_SPACE_READ_ONLY, 'Project is archived');
    }
    if (!rights.canManage) {
      throw new DomainException(ErrorCode.FORBIDDEN, 'No permission to manage project knowledge');
    }

    await this.txRunner.run(async (tx) => {
      const space = await this.repository.findById(spaceId, tx);
      const deleted = await this.repository.deleteProjectLink(tx, projectId, spaceId);
      if (deleted > 0) {
        const routing = (await this.audience?.forProjectLink(projectId, space, actor.id, tx)) ?? {};
        await this.eventBus.emit(
          tx,
          KB_EVENTS.SPACE_UNLINKED,
          { spaceId, projectId, ...routing },
          { actorId: actor.id, aggregateType: 'kb_space', aggregateId: spaceId },
        );
      }
    });
  }
}
