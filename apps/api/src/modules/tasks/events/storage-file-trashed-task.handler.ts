import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  FILE_EVENTS,
  TASK_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
  type TaskAttachmentRemovedPayload,
  type TaskAttachmentUpdatedPayload,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { audienceIds } from '../access/task-access.js';
import {
  TaskAttachmentsRepository,
  type TaskAttachmentWithTask,
} from '../attachments/task-attachments.repository.js';

/** Все роли участников проекта для кэшированной фильтрации WS-аудитории секретного проекта. */
const ALL_PROJECT_ROLES = ['manager', 'assistant', 'participant', 'observer'] as const;

/**
 * Реакция задач на операции с файлами из админки «Хранилище» и корзины (#495, Р5):
 * - `file.trashed`: строки `task_attachments` сохраняются для возможного `RESTORED`,
 *   по живым задачам рассылается тихое `task.attachment_removed { silent: true }`;
 * - `file.purged`: удаляет осиротевшие строки `task_attachments` и рассылает тихое
 *   `task.attachment_removed { silent: true }`;
 * - `file.restored`: по живым задачам рассылает `task.attachment_updated` для обновления
 *   карточки и кэша файла без шума в чате.
 */
@Injectable()
export class StorageFileTrashedTaskHandler implements DomainEventHandler<Record<string, unknown>> {
  static readonly eventTypes = [
    FILE_EVENTS.TRASHED,
    FILE_EVENTS.PURGED,
    FILE_EVENTS.RESTORED,
  ] as const;

  constructor(
    private readonly attachments: TaskAttachmentsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const raw = event.payload?.fileIds;
    const fileIds = Array.isArray(raw)
      ? raw.filter((id): id is string => typeof id === 'string')
      : [];
    if (fileIds.length === 0) return;

    const liveLinks = await this.attachments.findLiveByFileIds(fileIds);

    if (event.type === FILE_EVENTS.PURGED) {
      await this.txRunner.run(async (tx) => {
        await this.attachments.deleteByFileIds(fileIds, tx);
        const secretMembers = await this.preloadSecretMembers(liveLinks, tx);
        for (const link of liveLinks) {
          const audience = this.audienceFor(link.task, secretMembers);
          const payload: TaskAttachmentRemovedPayload = {
            taskId: link.task.id,
            number: link.task.number,
            audience,
            attachmentId: link.id,
            fileId: link.fileId,
            silent: true,
          };
          await this.eventBus.emit(tx, TASK_EVENTS.ATTACHMENT_REMOVED, payload, {
            actorId: event.actorId ?? null,
            aggregateType: 'task',
            aggregateId: link.task.id,
          });
        }
      });
      return;
    }

    if (liveLinks.length === 0) return;

    if (event.type === FILE_EVENTS.TRASHED) {
      await this.txRunner.run(async (tx) => {
        const secretMembers = await this.preloadSecretMembers(liveLinks, tx);
        for (const link of liveLinks) {
          const audience = this.audienceFor(link.task, secretMembers);
          const payload: TaskAttachmentRemovedPayload = {
            taskId: link.task.id,
            number: link.task.number,
            audience,
            attachmentId: link.id,
            fileId: link.fileId,
            silent: true,
          };
          await this.eventBus.emit(tx, TASK_EVENTS.ATTACHMENT_REMOVED, payload, {
            actorId: event.actorId ?? null,
            aggregateType: 'task',
            aggregateId: link.task.id,
          });
        }
      });
      return;
    }

    if (event.type === FILE_EVENTS.RESTORED) {
      await this.txRunner.run(async (tx) => {
        const secretMembers = await this.preloadSecretMembers(liveLinks, tx);
        for (const link of liveLinks) {
          const audience = this.audienceFor(link.task, secretMembers);
          const payload: TaskAttachmentUpdatedPayload = {
            taskId: link.task.id,
            number: link.task.number,
            audience,
            fileId: link.fileId,
            version: 1,
            size: 0,
          };
          await this.eventBus.emit(tx, TASK_EVENTS.ATTACHMENT_UPDATED, payload, {
            actorId: event.actorId ?? null,
            aggregateType: 'task',
            aggregateId: link.task.id,
          });
        }
      });
    }
  }

  /**
   * Предзагружает видимость проектов одним батч-запросом `knowledgeStates` внутри `tx`
   * и состав секретных проектов (fail-closed: при недоступном порте, выключенном флаге
   * `projects` или неизвестном проекте аудитория схлопывается в пустое множество, 0 утечек).
   */
  private async preloadSecretMembers(
    links: readonly TaskAttachmentWithTask[],
    tx: TransactionClient,
  ): Promise<Map<string, Set<string>>> {
    const out = new Map<string, Set<string>>();
    const projectIds = [
      ...new Set(
        links
          .map((link) => link.task.projectId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    ];
    if (projectIds.length === 0) return out;
    if (!this.projects || typeof this.projects.knowledgeStates !== 'function') {
      for (const projectId of projectIds) out.set(projectId, new Set());
      return out;
    }
    const states = await this.projects.knowledgeStates(projectIds, tx);
    for (const projectId of projectIds) {
      const state = states.get(projectId);
      if (state?.visibility === 'open') continue;
      if (state?.visibility === 'secret' && typeof this.projects.usersWithRoles === 'function') {
        const members = await this.projects.usersWithRoles(projectId, ALL_PROJECT_ROLES, tx);
        out.set(projectId, new Set(members));
      } else {
        out.set(projectId, new Set());
      }
    }
    return out;
  }

  private audienceFor(
    task: {
      creatorId: string;
      assigneeId: string;
      projectId: string | null;
      participants: readonly { userId: string; role: string }[];
    },
    secretMembers: ReadonlyMap<string, ReadonlySet<string>>,
  ): string[] {
    const raw = audienceIds(task);
    if (!task.projectId) return raw;
    const allowed = secretMembers.get(task.projectId);
    return allowed ? raw.filter((id) => allowed.has(id)) : raw;
  }
}
