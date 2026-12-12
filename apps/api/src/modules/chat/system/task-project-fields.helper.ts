import type { ModuleRef } from '@nestjs/core';
import {
  ui,
  type ProjectUpdatedPayload,
  type SystemFieldChangeItem,
  type TaskUpdatedPayload,
} from '@nodus/contracts';

import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  buildCustomFieldChangeItems,
  formatProjectVisibilityLabel,
  formatSystemIsoDate,
  formatTaskPriorityLabel,
  truncateInline,
} from './system-field-labels.helper.js';

/** Значимые стандартные поля `project.updated` для системного лога в `project_chat`. */
const PROJECT_FIELD_MAP: Record<string, keyof typeof ui.chat.systemMessage.fieldLabels> = {
  name: 'name',
  code: 'code',
  description: 'description',
  visibility: 'visibility',
  managerId: 'manager',
  assistantIds: 'assistants',
  clientId: 'client',
  startDate: 'startDate',
  endDate: 'endDate',
};

/** Собирает значимые изменённые поля и кастомные атрибуты из `task.updated`. */
export async function buildTaskUpdatedFieldItems(
  p: TaskUpdatedPayload,
  deps: { moduleRef?: ModuleRef; registry?: CustomFieldRegistry },
): Promise<SystemFieldChangeItem[]> {
  const labels = ui.chat.systemMessage.fieldLabels;
  const items: SystemFieldChangeItem[] = [];
  if (p.fields.includes('title') && p.title) {
    items.push({
      label: labels.title,
      ...(p.previousTitle ? { from: truncateInline(p.previousTitle, 60) } : {}),
      to: truncateInline(p.title, 60),
      source: 'field',
    });
  }
  if (p.fields.includes('description')) items.push({ label: labels.description, source: 'field' });
  if (p.fields.includes('priority')) {
    const from = formatTaskPriorityLabel(p.previousPriority);
    const to = formatTaskPriorityLabel(p.priority);
    items.push({
      label: labels.priority,
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      source: 'field',
    });
  }
  if (p.deadlineChanged) {
    const from = formatSystemIsoDate(p.previousDeadline ?? null);
    const to = formatSystemIsoDate(p.deadline ?? null);
    items.push({
      label: labels.deadline,
      ...(from ? { from } : {}),
      to: to ?? null,
      source: 'field',
    });
  }
  if (p.fields.includes('projectId')) {
    items.push({
      label: labels.project,
      ...(p.projectId === null ? { to: null } : {}),
      source: 'field',
    });
  }
  if (p.fields.includes('nodeId') && !p.fields.includes('projectId')) {
    items.push({
      label: labels.node,
      ...(p.nodeId === null ? { to: null } : {}),
      source: 'field',
    });
  }
  const cfItems = await buildCustomFieldChangeItems(p.customFieldChanges, deps);
  items.push(...cfItems);
  return items;
}

/** Собирает значимые изменённые поля и кастомные атрибуты из `project.updated`. */
export async function buildProjectUpdatedFieldItems(
  p: ProjectUpdatedPayload,
  deps: { moduleRef?: ModuleRef; registry?: CustomFieldRegistry },
): Promise<SystemFieldChangeItem[]> {
  const labels = ui.chat.systemMessage.fieldLabels;
  const items: SystemFieldChangeItem[] = [];
  for (const field of p.fields) {
    const key = PROJECT_FIELD_MAP[field];
    if (!key) continue;
    if (field === 'name' && p.name) {
      items.push({ label: labels.name, to: truncateInline(p.name, 60), source: 'field' });
    } else if (field === 'code') {
      items.push({
        label: labels.code,
        ...(p.code ? { to: truncateInline(p.code, 40) } : { to: null }),
        source: 'field',
      });
    } else if (field === 'visibility') {
      const rawVis = (p as Record<string, unknown>).visibility;
      const vis = formatProjectVisibilityLabel(typeof rawVis === 'string' ? rawVis : undefined);
      items.push({ label: labels.visibility, ...(vis ? { to: vis } : {}), source: 'field' });
    } else {
      items.push({ label: labels[key], source: 'field' });
    }
  }
  const cfItems = await buildCustomFieldChangeItems(p.customFieldChanges, deps);
  items.push(...cfItems);
  return items;
}
