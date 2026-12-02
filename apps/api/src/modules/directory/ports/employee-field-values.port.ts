import type { InjectionToken } from '@nestjs/common';

/**
 * Порт значений кастомных атрибутов сотрудников (#814): модуль
 * custom-fields считает последствия удаления определения и чистит значения,
 * но таблица `users` принадлежит directory (I3) — счётчик и уборка идут
 * только через этот порт. Значения живут JSONB-колонкой
 * `users.custom_fields` (одна строка — один сотрудник, паттерн tasks/letters).
 */
export const EMPLOYEE_FIELD_VALUES_READER: InjectionToken = 'EMPLOYEE_FIELD_VALUES_READER';

export interface EmployeeFieldValuesReader {
  /** Сколько карточек сотрудников имеют значение атрибута (все статусы:
   *  уволенные и приглашённые тоже — удаление стирает и их значения). */
  countValues(fieldId: string): Promise<number>;
}
