import { z } from 'zod';

import { userRefSchema } from '../directory/user-ref.schema.js';

/** Режим ожидания решения на текущем шаге задачи (#2018). */
export const taskAwaitingModeSchema = z.enum(['single', 'any', 'all', 'count', 'sequential']);
export type TaskAwaitingMode = z.infer<typeof taskAwaitingModeSchema>;

/** Статус конкретного участника в блоке «Ожидает решения» (#2018). */
export const taskAwaitingEntryStateSchema = z.enum(['waiting', 'pressed', 'queued']);
export type TaskAwaitingEntryState = z.infer<typeof taskAwaitingEntryStateSchema>;

/** Участник ожидания решения с микро-статусом (#2018). */
export const taskAwaitingMemberSchema = z.object({
  user: userRefSchema,
  state: taskAwaitingEntryStateSchema,
});
export type TaskAwaitingMember = z.infer<typeof taskAwaitingMemberSchema>;

/**
 * Единая сводка «Ожидает решения» для плитки канбана, слайдера и таблиц (#2018):
 * собирается из открытого `PressRound` текущей стадии или из живых `task_action_holders`.
 */
export const taskAwaitingSchema = z.object({
  mode: taskAwaitingModeSchema,
  required: z.number().int().min(1),
  pressed: z.number().int().min(0),
  total: z.number().int().min(1),
  label: z.string().nullable(),
  members: z.array(taskAwaitingMemberSchema).min(1),
});
export type TaskAwaitingSummary = z.infer<typeof taskAwaitingSchema>;
