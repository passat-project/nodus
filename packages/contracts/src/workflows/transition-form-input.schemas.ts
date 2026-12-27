import { z } from 'zod';

import { letterRegistrationInputSchema } from '../correspondence/letter-registration.schemas.js';
import {
  letterConfirmActorInputSchema,
  letterDeliveryMailInputSchema,
  letterDeliveryOtherInputSchema,
} from '../correspondence/outgoing-constants.js';
import { customFieldValuesInputSchema } from '../custom-fields/custom-field-values.js';
import { projectCompositionInputSchema } from '../projects/folder-tree.schemas.js';
import { TASK_ATTACHMENT_LIMITS } from '../tasks/task-attachment.schemas.js';

/**
 * Схемы ввода пользователя в окне перехода/действия (#380, #436, #463, #468).
 * Вынесены из `transition-form.schemas.ts` (I5, ≤ 300 строк); реэкспортируются оттуда же.
 */

/** Ввод формы создания задачи в окне шага (#463): подмножество тела
 *  `POST /tasks` без проекта/родителя/типа — их задаёт шаг. */
export const stepTaskInputSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(5000).optional(),
    assigneeId: z.uuid().optional(),
    coexecutorIds: z.array(z.uuid()).max(50).optional(),
    observerIds: z.array(z.uuid()).max(50).optional(),
    deadline: z.iso.datetime().optional(),
    priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
    customFields: customFieldValuesInputSchema.optional(),
  })
  .strict();
export type StepTaskInput = z.infer<typeof stepTaskInputSchema>;

/** Введённое в окне (тело выполнения перехода/действия). */
export const transitionFormInputSchema = z
  .object({
    registration: letterRegistrationInputSchema.optional(),
    deliveryMail: letterDeliveryMailInputSchema.optional(),
    deliveryOther: letterDeliveryOtherInputSchema.optional(),
    confirmActor: letterConfirmActorInputSchema.optional(),
    fields: z
      .object({
        description: z.string().trim().min(1).max(5000).optional(),
        /** `null` — осознанная очистка срока (кнопка «Убрать срок» в окне). */
        deadline: z.iso.datetime().nullable().optional(),
        assigneeId: z.uuid().optional(),
        /** `null` — осознанная очистка планового времени (пустое поле). */
        plannedMinutes: z.number().int().min(1).max(100_000).nullable().optional(),
        resolution: z.string().trim().min(1).max(5000).optional(),
        executorId: z.uuid().optional(),
        projectId: z.uuid().nullable().optional(),
        observerIds: z.array(z.uuid()).max(50).optional(),
        readerIds: z.array(z.uuid()).max(500).optional(),
        addresseeId: z.uuid().optional(),
        /** Крайний срок проекта (#856): `null` очищает дату. */
        endDate: z.iso.date().nullable().optional(),
        customFields: customFieldValuesInputSchema.optional(),
      })
      .strict()
      .refine(
        (v) =>
          [
            v.description,
            v.deadline,
            v.assigneeId,
            v.plannedMinutes,
            v.resolution,
            v.executorId,
            v.projectId,
            v.observerIds,
            v.readerIds,
            v.addresseeId,
            v.endDate,
          ].some((value) => value !== undefined) ||
          (v.customFields !== undefined && Object.keys(v.customFields).length > 0),
        { message: 'empty fields' },
      )
      .optional(),
    time: z
      .object({
        minutes: z.number().int().min(1).max(1440),
        date: z.iso.date(),
        comment: z.string().trim().max(500).optional(),
      })
      .strict()
      .optional(),
    result: z
      .object({
        text: z.string().trim().max(5000),
        messageIds: z.array(z.uuid()).max(50),
        /** Выбранные вложения сообщений; пусто — все вложения сообщений. */
        attachmentIds: z.array(z.uuid()).max(100).optional(),
        /** Прямые файлы результата (`task_attachments.file_id`, #1848). */
        fileIds: z.array(z.uuid()).max(TASK_ATTACHMENT_LIMITS.maxResultFiles).optional(),
      })
      .strict()
      .refine((v) => new Set(v.messageIds).size === v.messageIds.length, {
        message: 'duplicate message ids',
      })
      .refine((v) => new Set(v.attachmentIds ?? []).size === (v.attachmentIds ?? []).length, {
        message: 'duplicate attachment ids',
      })
      .refine((v) => new Set(v.fileIds ?? []).size === (v.fileIds ?? []).length, {
        message: 'duplicate file ids',
      })
      .optional(),
    comment: z.string().trim().min(1).max(2000).optional(),
    /** Окно дозаполнения шагов «Создать задачи по шаблону» и связей «по кнопке» (#436, #38). */
    steps: z
      .record(
        z.string().min(1).max(64),
        z
          .object({
            picks: z.array(z.string().min(1).max(200)).max(50).optional(),
            /** Исполнитель каждой задачи: ключ — отмеченное значение, у одиночной — `''`. */
            assignees: z
              .record(z.string().max(200), z.uuid())
              .refine((v) => Object.keys(v).length <= 50, { message: 'too many assignees' })
              .optional(),
            /** Срок каждой задачи (если карточка схемы запрашивает срок в окне). */
            deadlines: z
              .record(z.string().max(200), z.iso.datetime())
              .refine((v) => Object.keys(v).length <= 50, { message: 'too many deadlines' })
              .optional(),
            nodeId: z.uuid().optional(),
            task: stepTaskInputSchema.optional(),
            rows: z
              .array(
                z
                  .object({
                    title: z.string().trim().min(1).max(200),
                    assigneeId: z.uuid().optional(),
                    deadline: z.iso.datetime().optional(),
                  })
                  .strict(),
              )
              .min(1)
              .max(30)
              .optional(),
            registryFields: customFieldValuesInputSchema.optional(),
          })
          .strict(),
      )
      .refine((v) => Object.keys(v).length <= 50, { message: 'too many step inputs' })
      .optional(),
    /** Ввод элемента «Состав проекта» в окне кнопки проекта (#468, #38). */
    projectComposition: projectCompositionInputSchema.optional(),
    /** Возврат в статус с коллективной кнопкой (#434, В2): кого снова пригласить. */
    pressReturnUserIds: z.array(z.uuid()).max(500).optional(),
  })
  .strict();
export type TransitionFormInput = z.infer<typeof transitionFormInputSchema>;
