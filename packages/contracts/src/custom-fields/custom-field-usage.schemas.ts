import { z } from 'zod';

/**
 * Схема последствий удаления атрибута (`GET /custom-fields/definitions/:id/usage`).
 * Вынесена из `custom-field.schemas.ts` для соблюдения лимита строк файла (I5).
 */
export const customFieldUsageSchema = z.object({
  /** Количество записей с непустым значением атрибута по носителям. */
  values: z.object({
    task: z.number().int().min(0),
    letter: z.number().int().min(0),
    project: z.number().int().min(0),
    node: z.number().int().min(0),
    counterparty: z.number().int().min(0),
    /** Карточки сотрудников (#814): значения в `users.custom_fields`. */
    employee: z.number().int().min(0),
    /** Строки реестров (#636): значения в `registry_rows.custom_fields`. */
    registryRow: z.number().int().min(0).default(0),
    /** Бронирования ресурсов (#470): значения в `resource_bookings.custom_fields`. */
    resourceBooking: z.number().int().min(0).default(0),
  }),
  /** Формы, где атрибут стоит слотом. */
  forms: z.array(
    z
      .object({
        kind: z.enum([
          'task',
          'letter',
          'project_type',
          'node_kind',
          'registry_kind',
          'resource_type',
        ]),
        name: z.string().min(1),
        draft: z.boolean(),
      })
      .strict(),
  ),
  /** Опубликованные маршруты с `cf.<id>` в окне, гейте или условии решающего. */
  workflows: z.array(z.object({ id: z.uuid(), name: z.string().min(1) }).strict()),
  /** Места привязки (типы задач/писем, типы проектов, виды папок, реестры) и карточка сотрудника. */
  bindings: z.object({
    processTypes: z.array(z.object({ id: z.uuid(), name: z.string().min(1) }).strict()),
    projectTypes: z.array(z.object({ id: z.uuid(), name: z.string().min(1) }).strict()),
    nodeKinds: z.array(z.object({ id: z.uuid(), name: z.string().min(1) }).strict()),
    registries: z.array(z.object({ id: z.uuid(), name: z.string().min(1) }).strict()).default([]),
    resourceTypes: z
      .array(z.object({ id: z.uuid(), name: z.string().min(1) }).strict())
      .default([]),
    /** Карточка сотрудника отмечена в «Где используется». */
    employeeCard: z.boolean(),
  }),
  /** Заполнено ли глобальное значение (для isCompany). */
  companyValue: z.boolean(),
  /** Формулы (#632, F1): свои ячейки, формулы привязок типа/вида и слоты окон. */
  formulas: z
    .object({
      ownCells: z.number().int().min(0),
      typeDefaults: z.number().int().min(0),
      windowSlots: z.number().int().min(0),
    })
    .strict()
    .optional(),
});
export type CustomFieldUsage = z.infer<typeof customFieldUsageSchema>;
