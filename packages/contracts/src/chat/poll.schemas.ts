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

/** Символы, невидимые в тексте: мягкий перенос, нулевой ширины и
 *  направленные маркеры. Удаляются при сохранении; ZWJ (U+200D) и селекторы
 *  начертания (U+FE0F/U+FE0E) НЕ трогаем — иначе рвутся составные и цветные
 *  эмодзи. */
const INVISIBLE_POLL_CHARS = /[\u00AD\u200B\u200C\u200E\u200F\u2060\uFEFF]/gu;

/** Текст вопроса/варианта для ХРАНЕНИЯ: NFC (не NFKC — «№» и дроби остаются
 *  как ввёл человек), без управляющих и невидимых символов, одиночные пробелы. */
export function cleanPollText(value: string): string {
  return value
    .normalize('NFC')
    .replace(/\p{Cc}/gu, '')
    .replace(INVISIBLE_POLL_CHARS, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Ключ сравнения дублей: NFKC (визуально одинаковые формы), без невидимых
 *  символов и вариационных селекторов, нижний регистр. Для хранения НЕ
 *  используется — только для проверки повторов. */
export function pollTextDuplicateKey(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[\p{Cf}\p{Cc}\uFE0F\uFE0E]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase('ru-RU');
}

/** Вариант ответа: текст (ID выдаёт сервер; в блоке — снапшот). */
export const pollOptionInputSchema = z
  .string()
  .transform(cleanPollText)
  .pipe(z.string().min(1).max(100));
export type PollOptionInput = z.infer<typeof pollOptionInputSchema>;

/** Вопрос: та же очистка, что у вариантов (строка из невидимых символов —
 *  пустой вопрос). */
export const pollQuestionInputSchema = z
  .string()
  .transform(cleanPollText)
  .pipe(z.string().min(1).max(300));

/** Настройки и вопрос при создании/правке (до первого голоса). */
export const pollCreateSchema = z
  .object({
    question: pollQuestionInputSchema,
    options: z.array(pollOptionInputSchema).min(2).max(12),
    /** Несколько вариантов ответа (по умолчанию один). */
    multiple: z.boolean().default(false),
    /** Анонимный: имена голосующих не отдаются никому, включая автора. */
    anonymous: z.boolean().default(false),
    /** Разрешить менять голос до закрытия (по умолчанию да). */
    revote: z.boolean().default(true),
    /** Разрешить участникам добавлять свои варианты (не работает в анонимном, #1359). */
    allowAddOptions: z.boolean().default(false),
    /** Автоматическое закрытие; null/нет — без срока. */
    closesAt: z.iso.datetime().nullable().optional(),
  })
  .refine(
    (v) =>
      new Set(v.options.map((option) => pollTextDuplicateKey(option))).size === v.options.length,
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
  /** Дефолт true для обратной совместимости со старыми снапшотами payload в БД (#1359). */
  allowAddOptions: z.boolean().default(true),
  closesAt: z.iso.datetime().nullable(),
});
export type PollBlock = z.infer<typeof pollBlockSchema>;

/** Вариант в динамическом DTO: счётчик, «мой голос» и до 3 аватаров (#1359). */
export const pollOptionViewSchema = z.object({
  id: z.uuid(),
  text: z.string(),
  votes: z.number().int().min(0),
  mine: z.boolean(),
  /** До 3 проголосовавших за этот вариант (только открытый опрос при resultsVisible). */
  sampleVoters: z.array(userRefSchema).default([]),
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
  /** Настройка опроса: разрешено ли участникам предлагать свои варианты (#1359). */
  allowAddOptions: z.boolean().default(true),
  closesAt: z.iso.datetime().nullable(),
  /** Ручное закрытие автором/админом; null — закрыт по времени или открыт. */
  closedAt: z.iso.datetime().nullable(),
  /** Закрыт вручную или наступил closesAt. */
  closed: z.boolean(),
  totalVoters: z.number().int().min(0),
  /** Сумма выборов (при multiple больше totalVoters). */
  totalVotes: z.number().int().min(0),
  /** До 3 последних проголосовавших (открытый опрос, без привязки к вариантам, #1359). */
  recentVoters: z.array(userRefSchema).default([]),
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
  /** Может добавить свой вариант: участник, открыт, не анонимный, allowAddOptions, лимиты 12/3. */
  canAddOption: z.boolean(),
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
  /** Действующие участники чата, ещё не проголосовавшие в открытом опросе (#1359). */
  nonVoters: z.array(userRefSchema).default([]),
});
export type PollVotersResult = z.infer<typeof pollVotersResultSchema>;
