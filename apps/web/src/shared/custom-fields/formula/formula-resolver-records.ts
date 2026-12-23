import type { CustomFieldValues } from '@nodus/contracts';
import type { FormulaRecord, FormulaValue } from '@nodus/formula-engine';

import { demoNodeKinds } from '../../mocks/data/project-nodes.js';
import { findDemoProjectRow } from '../../mocks/data/projects.js';
import { canSeeProject, projectCustomFieldsOf } from '../../mocks/data/project-views.js';
import { demoRoles, mockEffectiveRoleIds } from '../../mocks/data/roles.js';
import { demoUserCards, demoUserListItems } from '../../mocks/data/users.js';
import { getMockActor } from '../../mocks/mock-actor.js';

import { fieldByNumber } from './formula-state.js';
import { toFormulaValue } from './formula-value-map.js';

/**
 * Адаптеры записей демо-мира в `FormulaRecord` (#632, #1808):
 * маппинг пользовательских и системных полей задачи, письма, проекта,
 * папки и сотрудника с проверкой видимости записей.
 */

/** Преобразует значения атрибутов и опциональный читатель системных полей в `FormulaRecord`. */
export function valuesRecord(
  values: CustomFieldValues,
  system?: (key: string) => FormulaValue | undefined,
): FormulaRecord {
  return {
    value: (number) => {
      const definition = fieldByNumber(number);
      if (!definition) return undefined;
      const raw = values[definition.id];
      if (raw === undefined || raw === null) return undefined;
      return toFormulaValue(definition, raw);
    },
    ...(system ? { system } : {}),
  };
}

/** Создаёт функцию чтения системных полей из плоского словаря значений. */
export function systemReader(
  entries: Record<string, FormulaValue | undefined>,
): (key: string) => FormulaValue | undefined {
  return (key) => entries[key];
}

/** Читатель системных полей задачи. */
export function taskSystem(task: {
  title?: string;
  number?: number;
  deadline?: string | null;
  createdAt?: string;
  stage?: { name?: string };
  assignee?: { id: string } | null;
  creator?: { id: string } | null;
}): (key: string) => FormulaValue | undefined {
  return systemReader({
    title: task.title,
    number: task.number,
    deadline: task.deadline ?? null,
    createdAt: task.createdAt,
    stage: task.stage?.name,
    assignee: task.assignee?.id ?? null,
    creator: task.creator?.id ?? null,
  });
}

/** Читатель системных полей письма. */
export function letterSystem(letter: {
  subject?: string | null;
  regNumber?: string | null;
  regDate?: string | null;
  receivedAt?: string;
  correspondent?: { id: string } | null;
  theirNumber?: string | null;
  theirDate?: string | null;
  executor?: { id: string } | null;
  resolver?: { id: string } | null;
  addressee?: { id: string } | null;
}): (key: string) => FormulaValue | undefined {
  return systemReader({
    subject: letter.subject ?? null,
    regNumber: letter.regNumber ?? null,
    regDate: letter.regDate ?? null,
    receivedAt: letter.receivedAt,
    correspondent: letter.correspondent?.id ?? null,
    theirNumber: letter.theirNumber ?? null,
    theirDate: letter.theirDate ?? null,
    executor: letter.executor?.id ?? null,
    resolver: letter.resolver?.id ?? null,
    addressee: letter.addressee?.id ?? null,
  });
}

/** Запись сотрудника для формул (`current_user`, `record_user`, `ref_field(user)`, #1808 Р4). */
export function employeeRecord(userId: string | null | undefined): FormulaRecord | null {
  if (!userId) return null;
  const card = demoUserCards.find((u) => u.id === userId);
  const item = demoUserListItems.find((u) => u.id === userId);
  if (!card && !item) return null;
  const roleIds = new Set(mockEffectiveRoleIds(userId));
  const roleNames = demoRoles.filter((role) => roleIds.has(role.id)).map((role) => role.name);
  const rawRate = card?.workRate ?? null;
  const workRate = rawRate !== null && rawRate > 0 ? rawRate : 1;
  return valuesRecord(
    card?.customFields ?? {},
    systemReader({
      displayName: card?.displayName ?? item?.displayName ?? null,
      firstName: card?.firstName ?? null,
      lastName: card?.lastName ?? null,
      middleName: card?.middleName ?? null,
      email: card?.email ?? item?.email ?? null,
      mobilePhone: card?.mobilePhone ?? null,
      city: card?.city ?? null,
      officeLocation: card?.officeLocation ?? null,
      workdayStart: card?.workdayStart ?? null,
      gender: card?.gender ?? null,
      status: card?.status ?? item?.status ?? null,
      departmentName: item?.departmentName ?? null,
      position: item?.positionName ?? null,
      isRemote: card?.isRemote ?? false,
      workRate,
      hiredAt: card?.hiredAt ?? null,
      birthDate: card?.birthDate ?? null,
      department: card?.departmentId ?? item?.departmentId ?? null,
      manager: card?.managerId ?? item?.managerId ?? null,
      roles: roleNames,
    }),
  );
}

/** Читатель системных полей проекта. */
export function projectSystem(row: {
  name?: string;
  status?: string;
  startDate?: string | null;
  endDate?: string | null;
  managerId?: string;
}): (key: string) => FormulaValue | undefined {
  return systemReader({
    name: row.name,
    status: row.status,
    startDate: row.startDate ?? null,
    endDate: row.endDate ?? null,
    manager: row.managerId ?? null,
  });
}

/** Читатель системных полей узла структуры (папки). */
export function nodeSystem(row: {
  name?: string;
  kindId?: string;
  createdAt?: string;
}): (key: string) => FormulaValue | undefined {
  const kind = demoNodeKinds.find((entry) => entry.id === row.kindId);
  return systemReader({
    name: row.name,
    kind: kind?.name,
    createdAt: row.createdAt,
  });
}

/** Формирует `FormulaRecord` задачи с пользовательскими и системными полями. */
export function taskRecord(
  task: { customFields?: CustomFieldValues } & Parameters<typeof taskSystem>[0],
): FormulaRecord {
  return valuesRecord(task.customFields ?? {}, taskSystem(task));
}

/** Задача видна формуле: без признака конфиденциальности и в видимом
 *  проекте (Р7: резолвер обязан отфильтровать выборку). Экспорт — резолвер
 *  создания (`formula-creation-resolver.ts`). */
export function isTaskVisible(task: {
  confidential?: boolean;
  project?: { id: string } | null;
}): boolean {
  if (task.confidential === true) return false;
  const projectId = task.project?.id;
  if (!projectId) return true;
  const row = findDemoProjectRow(projectId);
  return row ? canSeeProject(row, getMockActor()) : false;
}

/** Запись проекта, видимая текущему пользователю (иначе null).
 *  Экспорт — резолвер создания (`formula-creation-resolver.ts`). */
export function projectRecord(projectId: string | null): FormulaRecord | null {
  if (!projectId) return null;
  const row = findDemoProjectRow(projectId);
  if (!row || !canSeeProject(row, getMockActor())) return null;
  return valuesRecord(projectCustomFieldsOf(row), projectSystem(row));
}
