import { z } from 'zod';

import { stageColorSchema } from '../workflows/workflow-primitives.schemas.js';
import { pollBlockSchema } from './poll.schemas.js';
import { systemBlockSchema } from './system-block.schemas.js';

/**
 * Виды сообщений и блоки ленты (#380): `text` — обычное; `task_transition` —
 * блок перехода задачи (причина/итог окна); `letter_transition` — блок
 * перехода письма (#55, Р10: «Закрыть без регистрации», «Отменить
 * регистрацию» с причиной); `task_action` — нажатие действия без смены
 * статуса (#633); `step_message` — сообщение шага «Написать в чат» (#634).
 * Реестр блоков — закрытый union по виду; #313 добавит `system` без
 * переделки. Вынесено из chat.schemas.ts (I5: файл агрегата перерос 300
 * строк).
 */

export const chatMessageKindSchema = z.enum([
  'text',
  'task_transition',
  'task_action',
  'task_press',
  'letter_transition',
  'step_message',
  'poll',
  'system',
]);
export type ChatMessageKind = z.infer<typeof chatMessageKindSchema>;

/** Блок перехода задачи в ленте (#380): данные из payload события
 *  `task.stage_changed`; текст сообщения — причина (поиск/цитаты/превью
 *  уведомлений работают по `text`). */
export const taskTransitionBlockSchema = z.object({
  kind: z.literal('task_transition'),
  taskId: z.uuid(),
  recordId: z.uuid(),
  transitionName: z.string().min(1).max(32),
  fromStageName: z.string().min(1).max(40),
  toStageName: z.string().min(1).max(40),
  commentLabel: z.string().max(60).nullable(),
  result: z
    .object({
      fileCount: z.number().int().min(0),
      messageCount: z.number().int().min(0),
    })
    .nullable(),
});
export type TaskTransitionBlock = z.infer<typeof taskTransitionBlockSchema>;

/** Блок отметки сбора в ленте (#434): участник сдал результат или
 *  ответственный вернул его на доработку. Пишется только для адресных
 *  раундов; «Все сотрудники» блоков не создаёт (анти-спам). */
export const taskPressBlockSchema = z.object({
  kind: z.literal('task_press'),
  taskId: z.uuid(),
  transitionName: z.string().min(1).max(32),
  state: z.enum(['pressed', 'returned']),
  fileCount: z.number().int().min(0).nullable(),
  /** Сколько сотрудников возвращено одной операцией (state='returned'). */
  returnCount: z.number().int().min(0).nullable(),
});
export type TaskPressBlock = z.infer<typeof taskPressBlockSchema>;

/** Блок перехода письма (#55, Р10): из payload `correspondence.letter_stage_changed`
 *  (запись журнала `recordId`); текст сообщения — причина. Цвет цели — чип
 *  стадии, как в карточке письма. */
export const letterTransitionBlockSchema = z.object({
  kind: z.literal('letter_transition'),
  letterId: z.uuid(),
  recordId: z.uuid(),
  transitionName: z.string().min(1).max(32),
  fromStageName: z.string().min(1).max(40),
  toStageName: z.string().min(1).max(40),
  toStageColor: stageColorSchema,
  commentLabel: z.string().max(60).nullable(),
});
export type LetterTransitionBlock = z.infer<typeof letterTransitionBlockSchema>;

/** Блок действия задачи (#633): нажата кнопка без смены статуса. Данные из
 *  payload события `task.action_pressed`; текст — комментарий окна. Статус
 *  не меняется, поэтому в строке только название действия и статус, в
 *  котором нажали. */
export const taskActionBlockSchema = z.object({
  kind: z.literal('task_action'),
  taskId: z.uuid(),
  recordId: z.uuid(),
  actionName: z.string().min(1).max(40),
  stageName: z.string().min(1).max(40),
  commentLabel: z.string().max(60).nullable(),
  result: z
    .object({
      fileCount: z.number().int().min(0),
      messageCount: z.number().int().min(0),
    })
    .nullable(),
});
export type TaskActionBlock = z.infer<typeof taskActionBlockSchema>;

/** Сообщение шага «Написать в чат» (#634): текст шага, кнопка (или правило),
 *  от которой он пришёл, и запись-источник. Автор сообщения — нажавший
 *  (у правила — владелец правила либо системный актор `CHAT_SYSTEM_AUTHOR_ID`,
 *  если владелец не участвует в беседе), текст сообщения дублирует `text`:
 *  поиск, цитаты и превью уведомлений работают по тексту. */
export const stepMessageBlockSchema = z.object({
  kind: z.literal('step_message'),
  /** Текст шага (STEP_LIMITS.text = 1000). */
  text: z.string().min(1).max(1000),
  /** Название кнопки шага или правила — откуда сообщение. */
  buttonName: z.string().max(60),
  /** Источник сообщения (#1966): шаг кнопки (`step`, дефолт для старых записей) или правило (`rule`). */
  source: z.enum(['step', 'rule']).optional(),
  sourceKind: z.enum(['task', 'letter']),
  sourceId: z.uuid(),
  /** Итог «записи события» (#463, шаг с `attach: 'event_result'`): задача,
   *  созданная из записи, получила итог — блок «Задача «…»: итог» со
   *  ссылкой. Снимок на момент события: участники чата записи-источника
   *  видят итог её поручения (круг письма включает участников поручений). */
  eventResult: z
    .object({
      taskId: z.uuid(),
      number: z.number().int(),
      title: z.string().min(1).max(200),
      stageName: z.string().min(1).max(40),
      outcome: z.enum(['success', 'cancelled', 'rejected']).nullable(),
      text: z.string().max(5000),
    })
    .optional(),
});
export type StepMessageBlock = z.infer<typeof stepMessageBlockSchema>;

/** Реестр блоков — закрытый union по виду (#380, #733). */
export const chatMessageBlockSchema = z.discriminatedUnion('kind', [
  taskTransitionBlockSchema,
  taskPressBlockSchema,
  letterTransitionBlockSchema,
  taskActionBlockSchema,
  stepMessageBlockSchema,
  pollBlockSchema,
  systemBlockSchema,
]);
export type ChatMessageBlock = z.infer<typeof chatMessageBlockSchema>;

/** Поиск сообщений по id (окно перехода: файлы/сообщения итога бывают вне
 *  загруженной ленты): `ids=uuid,uuid` — 1..50 уникальных. */
export const lookupMessagesQuerySchema = z.object({
  ids: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .transform((raw) => raw.split(','))
    .pipe(
      z
        .array(z.uuid())
        .min(1)
        .max(50)
        .refine((ids) => new Set(ids).size === ids.length, { message: 'duplicate ids' }),
    ),
});
export type LookupMessagesQuery = z.infer<typeof lookupMessagesQuerySchema>;
