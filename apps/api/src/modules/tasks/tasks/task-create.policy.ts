import { Inject, Injectable } from '@nestjs/common';
import {
  applyCreationPresets,
  clearedRequiredKeys,
  companyDate,
  CREATION_FORM_LIMITS,
  effectiveCreationForm,
  ErrorCode,
  isTitleHidden,
  missingCreateFields,
  pastDateCreateFields,
  requiredCreateKeys,
  type CreateTaskBody,
  type CreationFieldKey,
  type CreationForm,
  type ProcessType,
  creationSlots,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { companyTimeZone } from '../../../core/time/company-time.js';

/**
 * Политика создания задачи по типу (#432, Р4–Р6) — ОДНА точка для всех
 * путей: `POST /tasks`, подзадачи, «В задачу» из чата, будущий ИИ-агент и
 * #436. Доступ к типу проверяет каталог (`resolveType` с актором), здесь —
 * скрытые значения формы и обязательность:
 *
 * 1. недействительный пресет (уволенный сотрудник) — 422 `PRESET_INVALID`:
 *    публикация такие значения отсекает, но сотрудник мог уволиться позже;
 * 2. скрытые значения формы ставятся поверх введённого — значение формы
 *    важнее (Р4), даже если клиент прислал своё;
 * 3. обязательные проверяются ПОСЛЕ умолчаний и пресетов: ответственного
 *    сервер ставит сам (постановщик), поэтому его «не хватает» не считает.
 */
@Injectable()
export class TaskCreatePolicy {
  constructor(@Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader) {}

  /** Тело после скрытых значений формы (с учётом выбранной ветки старта #1808); недействительный пресет — 422. */
  async withPresets(
    type: ProcessType,
    body: CreateTaskBody,
    form?: CreationForm,
    tx?: TransactionClient,
  ): Promise<CreateTaskBody> {
    const effective = form ?? formOf(type);
    const invalid = await this.invalidPresetFields(effective, tx);
    if (invalid.length > 0) {
      throw new DomainException(
        ErrorCode.PROCESS_TYPE_PRESET_INVALID,
        'Form preset references an unavailable value',
        { typeId: type.id, fields: invalid },
      );
    }
    return applyCreationPresets(effective, body);
  }

  /** Обязательные поля формы (и название, если оно не скрыто), которых нет после умолчаний (#432, #437, #1808). */
  assertComplete(type: ProcessType, body: CreateTaskBody, form?: CreationForm): void {
    const effective = form ?? formOf(type);
    if (!isTitleHidden(effective) && body.title.trim().length === 0) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Task title is required', {
        field: 'title',
      });
    }
    const missing = missingCreateFields(effective, body, {
      // Ответственного ставит сервер (постановщик), если форма его не задала.
      defaultsFilled: new Set(['assignee']),
    });
    if (missing.length === 0) return;
    throw new DomainException(
      ErrorCode.PROCESS_TYPE_FIELDS_REQUIRED,
      'Required creation fields are missing',
      { typeId: type.id, fields: missing, reason: 'create' },
    );
  }

  /**
   * Правило поля-даты «не раньше сегодня» (#437, #1808): проверяется при
   * создании по часовому поясу компании (`COMPANY_TIMEZONE`) для активной формы,
   * чтобы одобрение на следующий день не ломало уже поданную заявку.
   */
  assertDatesNotInPast(
    type: ProcessType,
    body: CreateTaskBody,
    now: Date = new Date(),
    timeZone: string = companyTimeZone(),
    form?: CreationForm,
  ): void {
    const past = pastDateCreateFields(form ?? formOf(type), body, now, timeZone);
    if (past.length === 0) return;
    throw new DomainException(
      ErrorCode.PROCESS_TYPE_DATE_IN_PAST,
      'Date fields cannot be earlier than company today',
      { typeId: type.id, fields: past, minDate: companyDate(now, timeZone) },
    );
  }

  /** Слоты-пресеты сотрудников, чьи значения не ссылаются на живых. */
  private async invalidPresetFields(
    form: CreationForm,
    tx?: TransactionClient,
  ): Promise<CreationFieldKey[]> {
    const slots = creationSlots(form).filter(
      (slot) =>
        slot.preset !== null &&
        (slot.key === 'assignee' || slot.key === 'coexecutors' || slot.key === 'observers'),
    );
    if (slots.length === 0) return [];
    const idsOf = (key: CreationFieldKey, preset: unknown): string[] =>
      key === 'assignee'
        ? typeof preset === 'string'
          ? [preset]
          : []
        : Array.isArray(preset)
          ? preset.slice(0, CREATION_FORM_LIMITS.presetList)
          : [];
    const all = slots.flatMap((slot) => idsOf(slot.key, slot.preset));
    if (all.length === 0) return [];
    const active = new Set(await this.profiles.filterActiveUserIds([...new Set(all)], tx));
    return slots
      .filter((slot) => idsOf(slot.key, slot.preset).some((id) => !active.has(id)))
      .map((slot) => slot.key);
  }
}

/** Эффективная форма типа: DTO уже несёт форму по умолчанию при `null`. */
function formOf(type: ProcessType): CreationForm {
  return effectiveCreationForm(type.creationForm, type.category);
}

/**
 * Проверка правила `minDate: 'today'` при ручной правке задачи (#437, security):
 * проверяются ТОЛЬКО фактически изменённые непустые даты — прежняя дата,
 * введённая при создании, не мешает одобрению или правке других полей на
 * следующий день, но сдвинуть поле даты в прошлое через `PATCH /tasks/:id`
 * больше нельзя (I8).
 */
export function assertPatchedDatesNotInPast(
  type: ProcessType,
  changed: { deadline?: string | null; customFields?: Record<string, unknown> },
  now: Date = new Date(),
  timeZone: string = companyTimeZone(),
  form?: CreationForm,
): void {
  const past = pastDateCreateFields(
    form ?? formOf(type),
    {
      title: '',
      ...(changed.deadline ? { deadline: changed.deadline } : {}),
      ...(changed.customFields
        ? { customFields: changed.customFields as CreateTaskBody['customFields'] }
        : {}),
    },
    now,
    timeZone,
  );
  if (past.length === 0) return;
  throw new DomainException(
    ErrorCode.PROCESS_TYPE_DATE_IN_PAST,
    'Date fields cannot be earlier than company today',
    { typeId: type.id, fields: past, minDate: companyDate(now, timeZone) },
  );
}

/** Обязательное при создании поле нельзя очистить (#432, Р5; с учётом ветки старта #1808). */
export function assertTaskRequiredFieldsKept(
  type: ProcessType,
  patch: {
    description?: string;
    deadline?: string | Date | null;
    projectId?: string | null;
    customFields?: Record<string, unknown>;
  },
  form?: CreationForm,
): void {
  const values: Record<string, unknown> = {};
  if (patch.description !== undefined) values.description = patch.description;
  if (patch.deadline !== undefined) values.deadline = patch.deadline;
  if (patch.projectId !== undefined) values.project = patch.projectId;
  for (const [fieldId, value] of Object.entries(patch.customFields ?? {})) {
    values[`cf.${fieldId}`] = value;
  }
  if (Object.keys(values).length === 0) return;
  const required: CreationFieldKey[] = requiredCreateKeys(form ?? formOf(type));
  const cleared = clearedRequiredKeys(required, values);
  if (cleared.length === 0) return;
  throw new DomainException(
    ErrorCode.PROCESS_TYPE_FIELDS_REQUIRED,
    'Required field cannot be cleared',
    { typeId: type.id, fields: cleared, reason: 'clear' },
  );
}
