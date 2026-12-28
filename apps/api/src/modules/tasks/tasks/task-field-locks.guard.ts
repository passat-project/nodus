import {
  changedLockKeys,
  creationSlots,
  customFieldKey,
  ErrorCode,
  fieldLocksAfterChange,
  fieldLocksOf,
  isTitleHidden,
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
 * Проверка полей «только чтение» на текущем статусе маршрута (#557, #1978, ADR-0037 п.4):
 * если патч фактически меняет поле из `readOnlyFields` стадии, операция
 * отклоняется с 422 `STAGE_FIELD_READ_ONLY` без возможности обхода с причиной.
 * Поля из `writableKeys` (явно выведенные в окне кнопки перехода или действия)
 * пропускаются — маршрут сам запрашивает их ввод в момент нажатия.
 */
export function assertStageReadOnlyFields(
  readOnlyFields: readonly string[] | undefined,
  values: LockableValues,
  patch: LockablePatch,
  writableKeys?: ReadonlySet<string>,
): void {
  if (!readOnlyFields || readOnlyFields.length === 0) return;
  const blockedSet = new Set(readOnlyFields);
  const blocked = changedLockKeys(values, patch).filter(
    (key) => blockedSet.has(key) && !writableKeys?.has(key),
  );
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
 * Проверка полей «только чтение» начальной стадии при создании задачи пользователем
 * (`POST /tasks`, SEC-1, #1978): поля, явно включённые в активную форму создания
 * (слоты `fields`, включая скрытые пресеты, открытый `title` и чип `planned`),
 * разрешается заполнить один раз в момент создания — после создания они останутся
 * «только чтение» на статусе. Попытка передать через API поле из `readOnlyFields`,
 * отсутствующее в форме создания, отклоняется с 422 `STAGE_FIELD_READ_ONLY`.
 */
export function assertInitialStageReadOnlyFields(
  readOnlyFields: readonly string[] | undefined,
  input: CreateTaskBody,
  form: CreationForm,
): void {
  if (!readOnlyFields || readOnlyFields.length === 0) return;
  const allowedFormKeys = new Set<string>(creationSlots(form).map((slot) => slot.key));
  if (!isTitleHidden(form)) allowedFormKeys.add('title');
  if (form.chips.includes('planned')) allowedFormKeys.add('plannedMinutes');
  const blockedSet = new Set(readOnlyFields);
  const blocked: string[] = [];
  const check = (key: string, present: boolean) => {
    if (present && blockedSet.has(key) && !allowedFormKeys.has(key)) blocked.push(key);
  };
  check('title', Boolean(input.title?.trim()));
  check('description', Boolean(input.description?.trim()));
  check('deadline', input.deadline !== undefined && input.deadline !== null);
  check('priority', input.priority !== undefined);
  check('plannedMinutes', input.plannedMinutes !== undefined && input.plannedMinutes !== null);
  check('assignee', input.assigneeId !== undefined);
  check('project', input.projectId !== undefined && input.projectId !== null);
  // Ключ `node` отдельно не входит в `LOCKABLE_SYSTEM_KEYS` — привязка к папке защищается под `'project'`
  // (и не ослабляется слотом/пресетом проекта, т.к. отдельного слота папки в форме создания нет).
  if (input.nodeId !== undefined && input.nodeId !== null && blockedSet.has('project')) {
    if (!blocked.includes('project')) blocked.push('project');
  }
  check('coexecutors', Boolean(input.coexecutorIds?.length));
  check('observers', Boolean(input.observerIds?.length));
  for (const [fieldId, val] of Object.entries(input.customFields ?? {})) {
    const key = customFieldKey(fieldId);
    if (val !== undefined && val !== null && blockedSet.has(key) && !allowedFormKeys.has(key)) {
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
