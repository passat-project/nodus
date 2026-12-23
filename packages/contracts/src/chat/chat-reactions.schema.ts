import { z } from 'zod';

import { userRefSchema } from '../directory/user-ref.schema.js';

/** Эмодзи-реакция на сообщение с составом проголосовавших (#124). */
export const messageReactionSchema = z.object({
  emoji: z.string().min(1),
  count: z.number().int().min(1),
  mine: z.boolean(),
  /** Поставившие реакцию (в порядке постановки): `count === users.length`. */
  users: z.array(userRefSchema),
});

export type MessageReaction = z.infer<typeof messageReactionSchema>;

/** Максимальная длина строки `emoji` в реакциях на сообщение (#1711). */
export const MESSAGE_REACTION_EMOJI_MAX_LENGTH = 32;

/** Проверяет отсутствие пробельных и управляющих символов в строке эмодзи. */
function isValidReactionEmoji(value: string): boolean {
  if (/\s/.test(value)) return false;
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/** Toggle своей реакции на сообщение (#1711: ограничение длины ≤32 и контроль символов). */
export const messageReactionToggleBodySchema = z.object({
  emoji: z
    .string()
    .trim()
    .min(1)
    .max(MESSAGE_REACTION_EMOJI_MAX_LENGTH)
    .refine(isValidReactionEmoji, 'Emoji must not contain whitespace or control characters'),
  /** true — снять свою реакцию; по умолчанию поставить. */
  remove: z.boolean().optional(),
});

export type MessageReactionToggleBody = z.infer<typeof messageReactionToggleBodySchema>;
