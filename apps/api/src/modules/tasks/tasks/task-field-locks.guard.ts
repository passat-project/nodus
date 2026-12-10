import {
  changedLockKeys,
  creationSlots,
  customFieldKey,
  ErrorCode,
  fieldLocksAfterChange,
  fieldLocksOf,
  lockActorOf,
  lockDenialOf,
  type CreateTaskBody,
  type CreationForm,
  type FieldLocks,
  type LockEditors,
  type LockablePatch,
  type LockableValues,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';

/**
 * Замок записи в писателе полей задачи (#496, Р4): проверка фактических
 * изменений и накопитель `lastChange`. Вынесено из `task-fields.writer.ts`
 * ради лимита строк (I5) — грамматика остаётся в контрактах, здесь только
 * превращение вердикта в 422.
 */

/** Значения полей строки для сравнения с патчем (замок — на изменении). */
export function lockValuesOf(row: {
  title: string;
  description: string;
  deadline: Date | null;
  priority: string;
  plannedMinutes: number | null;
  assigneeId: string;
  projectId: string | null;
  nodeId: string | null;
  customFields: unknown;
}): LockableValues {
  return {
    title: row.title,
    description: row.description,
    deadline: row.deadline?.toISOString() ?? null,
    priority: row.priority,
    plannedMinutes: row.plannedMinutes,
    assigneeId: row.assigneeId,
    projectId: row.projectId,
    nodeId: row.nodeId,
    customFields: (row.customFields as Record<string, unknown> | null) ?? {},
  };
}

/**
 * Закреплённый ключ, значение которого реально меняется, правит только
 * постановщик/`task.manage_any` с причиной или право `task.edit_locked` с
 * причиной; иначе 422 `FIELD_LOCKED`. Окно кнопки, которое снова просит
 * поле, пишет его мимо замка (В10) — `writableKeys`. Успех ручной правки
 * возвращает накопитель с `lastChange`; иначе `null` (колонка не пишется).
 */
export interface FieldLocksApplied {
  /** Накопитель с `lastChange` у затронутых замков. */
  locks: FieldLocks;
  /** Замки, которые эта правка задела: payload `task.updated.locks` (Р9). */
  changed: { key: string; editors: LockEditors }[];
}

export function assertFieldLocks(
  rawLocks: unknown,
  creatorId: string,
  values: LockableValues,
  actor: { id: string; permissions: readonly string[] },
  patch: LockablePatch,
  opts: { writableKeys?: ReadonlySet<string>; lockReason?: string },
): FieldLocksApplied | null {
  const locks = fieldLocksOf(rawLocks);
  const keys = changedLockKeys(values, patch);
  const denial = lockDenialOf(locks, keys, lockActorOf(actor, creatorId), opts.lockReason, {
    ...(opts.writableKeys ? { writable: opts.writableKeys } : {}),
  });
  if (denial) {
    throw new DomainException(ErrorCode.FIELD_LOCKED, 'Field is locked', denial, 422);
  }
  const affected = keys.filter((key) => locks[key] !== undefined && !opts.writableKeys?.has(key));
  if (affected.length === 0) return null;
  return {
    locks: fieldLocksAfterChange(locks, affected, {
      at: new Date().toISOString(),
      by: actor.id,
      reason: opts.lockReason ?? '',
    }),
    changed: affected.map((key) => ({ key, editors: locks[key]!.editors })),
  };
}

/**
 * Проверка полей «только чтение» на текущем статусе маршрута (#557, ADR-0037 п.4):
 * если патч фактически меняет поле из `readOnlyFields` стадии, операция
 * отклоняется с 422 `STAGE_FIELD_READ_ONLY` без возможности обхода с причиной.
 */
export function assertStageReadOnlyFields(
  readOnlyFields: readonly string[] | undefined,
  values: LockableValues,
  patch: LockablePatch,
): void {
  if (!readOnlyFields || readOnlyFields.length === 0) return;
  const blockedSet = new Set(readOnlyFields);
  const blocked = changedLockKeys(values, patch).filter((key) => blockedSet.has(key));
  if (blocked.length > 0) {
    throw new DomainException(
      ErrorCode.STAGE_FIELD_READ_ONLY,
      'Field is read-only at current stage',
      { fields: blocked },
      422,
    );
  }
}

/**
 * Проверка полей «только чтение» начальной стадии при создании задачи пользователем (`POST /tasks`, SEC-1):
 * если клиент передал значение поля из `initial.readOnlyFields` и оно не перекрыто скрытым пресетом
 * формы создания (`slot.preset !== null`), запрос отклоняется с 422 `STAGE_FIELD_READ_ONLY`.
 */
export function assertInitialStageReadOnlyFields(
  readOnlyFields: readonly string[] | undefined,
  input: CreateTaskBody,
  form: CreationForm,
): void {
  if (!readOnlyFields || readOnlyFields.length === 0) return;
  const presetKeys = new Set<string>(
    creationSlots(form)
      .filter((slot) => slot.preset !== null)
      .map((slot) => slot.key),
  );
  const blockedSet = new Set(readOnlyFields);
  const blocked: string[] = [];
  const check = (key: string, present: boolean) => {
    if (present && blockedSet.has(key) && !presetKeys.has(key)) blocked.push(key);
  };
  check('title', Boolean(input.title?.trim()));
  check('description', Boolean(input.description?.trim()));
  check('deadline', input.deadline !== undefined && input.deadline !== null);
  check('priority', input.priority !== undefined);
  check('plannedMinutes', input.plannedMinutes !== undefined && input.plannedMinutes !== null);
  check('assignee', input.assigneeId !== undefined);
  check('project', input.projectId !== undefined && input.projectId !== null);
  // Ключ `node` отдельно не входит в `LOCKABLE_SYSTEM_KEYS` — привязка к папке защищается под `'project'`
  // (и не ослабляется пресетом проекта, т.к. пресета папки в форме создания нет).
  if (input.nodeId !== undefined && input.nodeId !== null && blockedSet.has('project')) {
    if (!blocked.includes('project')) blocked.push('project');
  }
  check('coexecutors', Boolean(input.coexecutorIds?.length));
  check('observers', Boolean(input.observerIds?.length));
  for (const [fieldId, val] of Object.entries(input.customFields ?? {})) {
    const key = customFieldKey(fieldId);
    if (val !== undefined && val !== null && blockedSet.has(key) && !presetKeys.has(key)) {
      blocked.push(key);
    }
  }
  if (blocked.length > 0) {
    throw new DomainException(
      ErrorCode.STAGE_FIELD_READ_ONLY,
      'Field is read-only at initial stage',
      { fields: blocked },
      422,
    );
  }
}
