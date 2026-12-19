import { z } from 'zod';

/**
 * Четырёхуровневые счётчики непрочитанных сообщений мессенджера (#456, В1):
 * - `urgent` (золотисто-янтарный бейдж с молнией `⚡` без цифр, токен `warning`):
 *   срочные сообщения («молния», пробивают Mute);
 * - `important` (красный `CountBadge`, только при `urgent === 0`): личные сообщения,
 *   `@упоминания` и прямые ответы (`reply`) на сообщения пользователя;
 * - `normal` (серый `CountBadge`, только при `urgent === 0 && important === 0`):
 *   обычные рабочие сообщения в группах, «Общем чате», «Канале» (включая ответы в
 *   наблюдаемых тредах канала без `@упоминания` и прямого ответа пользователю),
 *   своих задачах/письмах и отслеживаемых папках;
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

/** Сводка непрочитанных по вкладкам мессенджера (#456, #1510):
 *  две рабочие вкладки `chats` и `projects` без пересечений.
 *  `total` на левой рейке математически равен `chats + projects`. */
export const chatUnreadSummarySchema = z.object({
  /** Вкладка «Чаты»: личные, группы и непроектные каналы. */
  chats: unreadBucketsSchema,
  /** Вкладка «Проекты»: все ветки проектов пользователя и виртуальное пространство «Без проекта». */
  projects: unreadBucketsSchema,
  /** Итог на левой рейке «Мессенджер» без двойного счёта (`chats + projects`). */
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

/** Проверяет наличие «действенных» непрочитанных (`urgent`, `important` или `normal` без тихих переходов). */
export function hasActionableUnread(buckets: UnreadBuckets | null | undefined): boolean {
  if (!buckets) return false;
  return buckets.urgent > 0 || buckets.important > 0 || buckets.normal > 0;
}

/**
 * Числовой ранг приоритета непрочитанных для сортировки рабочей очереди
 * «Проектов», «Задач» и «Писем» (#1510):
 * - 3 — есть срочные молнии (`urgent`);
 * - 2 — есть важные (`important`: личка, `@упоминания`, прямые ответы на ваши сообщения);
 * - 1 — есть обычные рабочие (`normal`);
 * - 0 — только тихие точки или всё прочитано.
 */
export function unreadPriorityRank(buckets: UnreadBuckets | null | undefined): number {
  if (!buckets) return 0;
  if (buckets.urgent > 0) return 3;
  if (buckets.important > 0) return 2;
  if (buckets.normal > 0) return 1;
  return 0;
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
