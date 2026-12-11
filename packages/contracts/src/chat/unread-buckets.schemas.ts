import { z } from 'zod';

/**
 * Четырёхуровневые счётчики непрочитанных сообщений мессенджера (#456, В1):
 * - `urgent` (золотисто-янтарный бейдж с молнией `⚡` без цифр, токен `warning`):
 *   срочные сообщения («молния», пробивают Mute);
 * - `important` (красный `CountBadge`, только при `urgent === 0`): личные сообщения,
 *   `@упоминания`, прямые ответы и наблюдаемые треды Канала;
 * - `normal` (серый `CountBadge`, только при `urgent === 0 && important === 0`):
 *   обычные рабочие сообщения в группах, «Общем чате», «Канале», своих задачах/письмах
 *   и отслеживаемых папках;
 * - `quiet` (тихая точка, только когда выше `0`):
 *   сообщения в замьюченных беседах и системные блоки переходов статусов.
 */
export const unreadBucketsSchema = z.object({
  urgent: z.number().int().min(0),
  important: z.number().int().min(0),
  normal: z.number().int().min(0),
  quiet: z.number().int().min(0),
});

export type UnreadBuckets = z.infer<typeof unreadBucketsSchema>;

/** Сводка непрочитанных по вкладкам мессенджера (#456, В1):
 *  каждый срез несёт раскладку `{ important, normal, quiet }`.
 *  `total` на левой рейке дедуплицирован (одно сообщение считается ровно один раз). */
export const chatUnreadSummarySchema = z.object({
  /** Вкладка «Чаты»: личные, группы и непроектные каналы. */
  chats: unreadBucketsSchema,
  /** Вкладка «Проекты»: все ветки проектов (`project_id IS NOT NULL`). */
  projects: unreadBucketsSchema,
  /** Вкладка «Задачи»: `type = 'task'`. */
  tasks: unreadBucketsSchema,
  /** Вкладка «Письма»: `type = 'letter'`. */
  letters: unreadBucketsSchema,
  /** Итог на левой рейке «Мессенджер» без двойного счёта проектных задач/писем. */
  total: unreadBucketsSchema,
});
export type ChatUnreadSummary = z.infer<typeof chatUnreadSummarySchema>;

/** Нулевые счётчики непрочитанных по всем четырём уровням важности. */
export const EMPTY_UNREAD_BUCKETS: UnreadBuckets = {
  urgent: 0,
  important: 0,
  normal: 0,
  quiet: 0,
};

/** Суммарное количество непрочитанных сообщений во всех уровнях важности. */
export function totalUnreadBuckets(buckets: UnreadBuckets | null | undefined): number {
  if (!buckets) return 0;
  return buckets.urgent + buckets.important + buckets.normal + buckets.quiet;
}

/** Суммирует два набора счётчиков непрочитанных покомпонентно. */
export function addUnreadBuckets(a: UnreadBuckets, b: UnreadBuckets): UnreadBuckets {
  return {
    urgent: a.urgent + b.urgent,
    important: a.important + b.important,
    normal: a.normal + b.normal,
    quiet: a.quiet + b.quiet,
  };
}
