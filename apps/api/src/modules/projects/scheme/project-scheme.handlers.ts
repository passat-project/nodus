import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  PROJECT_EVENTS,
  TASK_EVENTS,
  automationViaSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { TASK_REF_READER, type TaskRefReader } from '../../tasks/ports/task-ref-reader.port.js';
import { ProjectSchemeTriggerService } from './project-scheme-trigger.service.js';

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/** Извлекает текущую глубину цепочки автоматизации `via.chain` из payload события (0 для ручных). */
function readEventChain(payload: Record<string, unknown>): number {
  const parsed = automationViaSchema.safeParse(payload['via']);
  return parsed.success ? (parsed.data.chain ?? 1) : 0;
}

/** Извлекает набор изменённых ключей полей из payload события правки задачи, папки или проекта. */
function changedFieldsOf(payload: Record<string, unknown>): Set<string> {
  const fields = new Set<string>();
  if (Array.isArray(payload.fields)) {
    for (const f of payload.fields) {
      if (typeof f === 'string') fields.add(f);
    }
  }
  if (Array.isArray(payload.customFieldChanges)) {
    for (const c of payload.customFieldChanges) {
      if (c && typeof c === 'object' && typeof (c as { fieldId?: unknown }).fieldId === 'string') {
        fields.add(`cf.${(c as { fieldId: string }).fieldId}`);
      }
    }
  }
  return fields;
}

/** Определяет `projectId` задачи из payload события или через read-порт `TASK_REF_READER` (#38). */
async function resolveTaskProjectId(
  payload: Record<string, unknown>,
  taskId: string,
  taskRefs?: TaskRefReader,
): Promise<string | null> {
  const fromPayload = str(payload.projectId);
  if (fromPayload) return fromPayload;
  if (!taskRefs) return null;
  const refs = await taskRefs.refs([taskId]);
  return refs[0]?.projectId ?? null;
}

/** Обработчик смены стадии задачи → триггеры «сама» и авто-вехи схемы проекта (#38 п.7, п.12). */
@Injectable()
export class TaskStageChangedProjectSchemeHandler {
  static readonly eventType = TASK_EVENTS.STAGE_CHANGED;
  constructor(
    private readonly triggers: ProjectSchemeTriggerService,
    @Optional() @Inject(TASK_REF_READER) private readonly taskRefs?: TaskRefReader,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const taskId = str(event.payload.taskId);
    if (!taskId) return;
    const projectId = await resolveTaskProjectId(event.payload, taskId, this.taskRefs);
    if (!projectId) return;
    await this.triggers.onTaskEvent({
      projectId,
      taskId,
      kind: 'stage_changed',
      chain: readEventChain(event.payload),
    });
  }
}

/** Обработчик правки полей задачи → триггеры `field_changed` схемы проекта (#38 п.7). */
@Injectable()
export class TaskUpdatedProjectSchemeHandler {
  static readonly eventType = TASK_EVENTS.UPDATED;
  constructor(
    private readonly triggers: ProjectSchemeTriggerService,
    @Optional() @Inject(TASK_REF_READER) private readonly taskRefs?: TaskRefReader,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const taskId = str(event.payload.taskId);
    if (!taskId) return;
    const changedFields = changedFieldsOf(event.payload);
    if (changedFields.size === 0) return;
    const projectId = await resolveTaskProjectId(event.payload, taskId, this.taskRefs);
    if (!projectId) return;
    await this.triggers.onTaskEvent({
      projectId,
      taskId,
      kind: 'updated',
      changedFields,
      chain: readEventChain(event.payload),
    });
  }
}

/** Обработчик правки полей папки проекта → триггеры `field_changed` по полям папки (#38 п.7). */
@Injectable()
export class ProjectNodeUpdatedProjectSchemeHandler {
  static readonly eventType = PROJECT_EVENTS.NODE_UPDATED;
  constructor(private readonly triggers: ProjectSchemeTriggerService) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const projectId = str(event.payload.projectId);
    const nodeId = str(event.payload.nodeId);
    if (!projectId || !nodeId) return;
    const changedFields = changedFieldsOf(event.payload);
    if (changedFields.size === 0) return;
    await this.triggers.onFolderOrProjectFieldChanged({
      projectId,
      nodeId,
      changedFields,
      chain: readEventChain(event.payload),
    });
  }
}

/** Обработчик правки полей проекта → триггеры `field_changed` по полям проекта (#38 п.7). */
@Injectable()
export class ProjectUpdatedProjectSchemeHandler {
  static readonly eventType = PROJECT_EVENTS.UPDATED;
  constructor(private readonly triggers: ProjectSchemeTriggerService) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const projectId = str(event.payload.projectId);
    if (!projectId) return;
    const changedFields = changedFieldsOf(event.payload);
    if (changedFields.size === 0) return;
    await this.triggers.onFolderOrProjectFieldChanged({
      projectId,
      nodeId: null,
      changedFields,
      chain: readEventChain(event.payload),
    });
  }
}

/** Обработчик смены статуса проекта → исходящие связи статуса и готовые вехи (#38). */
@Injectable()
export class ProjectStageChangedProjectSchemeHandler {
  static readonly eventType = PROJECT_EVENTS.STAGE_CHANGED;
  constructor(private readonly triggers: ProjectSchemeTriggerService) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const projectId = str(event.payload.projectId);
    const toStageId = str(event.payload.toStageId);
    if (!projectId || !toStageId) return;
    await this.triggers.onProjectStageChanged({
      projectId,
      toStageId,
      chain: readEventChain(event.payload),
    });
  }
}

/** Обработчик удаления папки проекта → пересчёт готовых авто-вех после сокращения состава (#38). */
@Injectable()
export class ProjectNodeDeletedProjectSchemeHandler {
  static readonly eventType = PROJECT_EVENTS.NODE_DELETED;
  constructor(private readonly triggers: ProjectSchemeTriggerService) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const projectId = str(event.payload.projectId);
    if (!projectId) return;
    await this.triggers.onProjectNodeDeleted({
      projectId,
      chain: readEventChain(event.payload),
    });
  }
}
