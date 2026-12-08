import { Injectable } from '@nestjs/common';
import { PROJECT_EVENTS, TASK_EVENTS, type DomainEvent } from '@nodus/contracts';

import { ProjectSchemeTriggerService } from './project-scheme-trigger.service.js';

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/** Извлекает набор изменённых ключей полей из payload события правки задачи. */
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

/** Обработчик смены стадии задачи → триггеры «сама» и авто-вехи схемы проекта (#38). */
@Injectable()
export class TaskStageChangedProjectSchemeHandler {
  static readonly eventType = TASK_EVENTS.STAGE_CHANGED;
  constructor(private readonly triggers: ProjectSchemeTriggerService) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const projectId = str(event.payload.projectId);
    const taskId = str(event.payload.taskId);
    if (!projectId || !taskId) return;
    await this.triggers.onTaskEvent({ projectId, taskId, kind: 'stage_changed' });
  }
}

/** Обработчик правки полей задачи → триггеры `field_changed` схемы проекта (#38). */
@Injectable()
export class TaskUpdatedProjectSchemeHandler {
  static readonly eventType = TASK_EVENTS.UPDATED;
  constructor(private readonly triggers: ProjectSchemeTriggerService) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const projectId = str(event.payload.projectId);
    const taskId = str(event.payload.taskId);
    if (!projectId || !taskId) return;
    const changedFields = changedFieldsOf(event.payload);
    if (changedFields.size === 0) return;
    await this.triggers.onTaskEvent({ projectId, taskId, kind: 'updated', changedFields });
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
    await this.triggers.onProjectStageChanged({ projectId, toStageId });
  }
}
