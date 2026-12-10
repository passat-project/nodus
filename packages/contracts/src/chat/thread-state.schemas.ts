import { z } from 'zod';

/** Пакетное удаление (лимит 100 — явный, как у Telegram; превышение —
 *  ошибка валидации, не молчаливое обрезание). */
export const batchDeleteMessagesBodySchema = z.object({
  messageIds: z.array(z.uuid()).min(1).max(100),
});
export type BatchDeleteMessagesBody = z.infer<typeof batchDeleteMessagesBodySchema>;

/** Состояние трэда для ТЕКУЩЕГО пользователя (раунд 3, «честная видимость
 *  уведомлений»: счётчик трэда и точку «есть новые» видит только наблюдатель).
 *  Наблюдатель = нажал «Следить», писал в трэде, отмечен @ или автор поста. */
export const threadStateSchema = z.object({
  threadRootId: z.uuid(),
  /** Я наблюдатель этого трэда (кнопка «Следить» в шапке окна треда). */
  watched: z.boolean(),
  /** Непрочитанные чужие ответы с моего watermark трэда (0 у не-наблюдателей). */
  unreadCount: z.number().int().min(0),
});
export type ThreadState = z.infer<typeof threadStateSchema>;

/** GET /chat/conversations/:id/threads/state — снимок состояний всех трэдов
 *  беседы, где текущий пользователь — наблюдатель (не пагинируется: объём
 *  ограничен числом трэдов беседы у одного пользователя). */
export const threadStateListSchema = z.object({ items: z.array(threadStateSchema) });
export type ThreadStateList = z.infer<typeof threadStateListSchema>;

/** POST /chat/conversations/:id/threads/:rootId/watch — toggle наблюдения
 *  (идемпотентный: повтор с тем же Idempotency-Key возвращает первый результат).
 *  Watching=false снимает наблюдение кнопкой (реплай/@ добавят снова). */
export const threadWatchResultSchema = z.object({ watching: z.boolean() });
export type ThreadWatchResult = z.infer<typeof threadWatchResultSchema>;

/** POST /chat/conversations/:id/messages/:messageId/listened — отметка о
 *  прослушивании голосового сообщения текущим пользователем (#1172):
 *  идемпотентна, гасит точку «не прослушано» в ленте и других вкладках. */
export const voiceListenedResultSchema = z.object({
  messageId: z.uuid(),
  listened: z.boolean(),
});
export type VoiceListenedResult = z.infer<typeof voiceListenedResultSchema>;
