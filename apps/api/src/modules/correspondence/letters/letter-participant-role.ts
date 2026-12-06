/**
 * Роли участника письма (#463): одна строка `letter_participants` на пару
 * «письмо + сотрудник + роль», поэтому человек может быть в письме сразу в
 * нескольких ролях. `participant` — участник обсуждения («Присоединиться»,
 * приглашение канцелярией), `observer` — наблюдатель, `reader` — получатель
 * ознакомления, `task` — участник поручения (производная строка: модуль писем
 * пересобирает её по событиям задач), `round` — участник маршрута/сбора
 * исходящего (согласующие, подписанты — #464). Список закрыт CHECK-ом в миграции.
 */
export const LETTER_PARTICIPANT_ROLES = [
  'participant',
  'observer',
  'reader',
  'task',
  'round',
] as const;

export type LetterParticipantRole = (typeof LETTER_PARTICIPANT_ROLES)[number];
