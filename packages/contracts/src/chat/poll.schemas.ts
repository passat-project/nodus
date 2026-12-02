import { z } from 'zod';

import { userRefSchema } from '../directory/user-ref.schema.js';

/**
 * Опросы в чатах (#1121): контракты создания, голосования, результатов и
 * выгрузки. Опрос — сообщение `kind='poll'`: статический снимок вопроса и
 * вариантов живёт в `message.block` (payload сообщения), динамика (голоса,
 * «мой голос», права) — в `message.poll` (отдельные таблицы, батч в DTO).
 *
 * Ограничения — канон Telegram: вопрос ≤ 300, 2–12 вариантов по ≤ 100,
 * один или несколько ответов, анонимный/открытый, переголосование, закрытие
 * по времени.
 */

/** Вариант ответа: текст (ID выдаёт сервер; в блоке — снапшот). */
export function normalizePollOptionText(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[\p{Cf}\p{Cc}\uFE0F\uFE0E]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export const pollOptionInputSchema = z
  .string()
  .transform(normalizePollOptionText)
  .pipe(z.string().min(1).max(100));
export type PollOptionInput = z.infer<typeof pollOptionInputSchema>;

/** Настройки и вопрос при создании/правке (до первого голоса). */
export const pollCreateSchema = z
  .object({
    question: z.string().trim().min(1).max(300),
    options: z.array(pollOptionInputSchema).min(2).max(12),
    /** Несколько вариантов ответа (по умолчанию один). */
    multiple: z.boolean().default(false),
    /** Анонимный: имена голосующих не отдаются никому, включая автора. */
    anonymous: z.boolean().default(false),
    /** Разрешить менять голос до закрытия (по умолчанию да). */
    revote: z.boolean().default(true),
    /** Автоматическое закрытие; null/нет — без срока. */
    closesAt: z.iso.datetime().nullable().optional(),
  })
  .refine(
    (v) =>
      new Set(v.options.map((option) => normalizePollOptionText(option).toLocaleLowerCase('ru-RU')))
        .size === v.options.length,
    { message: 'poll options must be unique', path: ['options'] },
  );
export type PollCreateBody = z.infer<typeof pollCreateSchema>;

/** Правка опроса до первого голоса: тот же набор полей (варианты можно
 *  добавлять/удалять/переименовывать — голосов ещё нет). */
export const pollEditBodySchema = pollCreateSchema;
export type PollEditBody = z.infer<typeof pollEditBodySchema>;

/** Статический блок сообщения-опроса (payload, переживает перезагрузку и
 *  старые кэши; динамику не содержит). */
export const pollBlockSchema = z.object({
  kind: z.literal('poll'),
  pollId: z.uuid(),
  question: z.string().min(1).max(300),
  options: z
    .array(
      z.object({
        id: z.uuid(),
        text: z.string().min(1).max(100),
      }),
    )
    .min(2)
    .max(12),
  multiple: z.boolean(),
  anonymous: z.boolean(),
  revote: z.boolean(),
  closesAt: z.iso.datetime().nullable(),
});
export type PollBlock = z.infer<typeof pollBlockSchema>;

/** Вариант в динамическом DTO: счётчик и «мой голос». */
export const pollOptionViewSchema = z.object({
  id: z.uuid(),
  text: z.string(),
  votes: z.number().int().min(0),
  mine: z.boolean(),
});
export type PollOptionView = z.infer<typeof pollOptionViewSchema>;

/** Динамическое состояние опроса для текущего зрителя. */
export const pollViewSchema = z.object({
  pollId: z.uuid(),
  question: z.string(),
  options: z.array(pollOptionViewSchema),
  multiple: z.boolean(),
  anonymous: z.boolean(),
  revote: z.boolean(),
  closesAt: z.iso.datetime().nullable(),
  /** Ручное закрытие автором/админом; null — закрыт по времени или открыт. */
  closedAt: z.iso.datetime().nullable(),
  /** Закрыт вручную или наступил closesAt. */
  closed: z.boolean(),
  totalVoters: z.number().int().min(0),
  /** Сумма выборов (при multiple больше totalVoters). */
  totalVotes: z.number().int().min(0),
  /** Зритель видит распределение: закрыт, уже голосовал, автор или админ.
   *  До этого сервер отдаёт только totalVoters/membersCount, а votes = 0. */
  resultsVisible: z.boolean(),
  /** Участников чата на момент выдачи — знаменатель «X из Y». */
  membersCount: z.number().int().min(0),
  myOptionIds: z.array(z.uuid()),
  /** Может ли зритель голосовать сейчас (член, открыт, переголосование). */
  canVote: z.boolean(),
  /** Автор или админ/владелец беседы; в личной — только автор. */
  canClose: z.boolean(),
  /** Правка вопроса/вариантов — автор до первого голоса. */
  canEdit: z.boolean(),
  /** Выгрузка Excel — те же права, что у закрытия. */
  canExport: z.boolean(),
});
export type PollView = z.infer<typeof pollViewSchema>;

/** Голосование: итоговый набор вариантов (для одного — ровно один). */
export const pollVoteBodySchema = z
  .object({
    optionIds: z.array(z.uuid()).min(1).max(12),
  })
  .refine((v) => new Set(v.optionIds).size === v.optionIds.length, {
    message: 'optionIds must be unique',
    path: ['optionIds'],
  });
export type PollVoteBody = z.infer<typeof pollVoteBodySchema>;

/** Добавить свой вариант в открытый опрос (любой участник, сразу всем). */
export const pollOptionAddSchema = z.object({
  text: pollOptionInputSchema,
});
export type PollOptionAddBody = z.infer<typeof pollOptionAddSchema>;

/** Строка списка «кто голосовал» (только открытый опрос). */
export const pollVoterSchema = z.object({
  user: userRefSchema,
  optionIds: z.array(z.uuid()),
  votedAt: z.iso.datetime(),
});
export type PollVoter = z.infer<typeof pollVoterSchema>;

export const pollVotersResultSchema = z.object({
  items: z.array(pollVoterSchema),
  total: z.number().int().min(0),
});
export type PollVotersResult = z.infer<typeof pollVotersResultSchema>;
