import { z } from 'zod';

import { userStatusSchema } from './user.schemas.js';

/**
 * Денормализованный снапшот сотрудника в чужих DTO (задачи, письма, чаты):
 * списки не ходят в справочник за каждым именем. Актуальное имя — в directory.
 * Поле `status` опционально ради совместимости со старыми снапшотами событий
 * и моками; живой `UserProfileProvider.findRefs` всегда отдаёт актуальный статус (#1686).
 */
export const userRefSchema = z.object({
  id: z.uuid(),
  displayName: z.string().min(1),
  /** Аватар — файл-дериват (#192): ОТНОСИТЕЛЬНЫЙ подписанный путь
   * `/api/v1/files/<id>/content?exp=&sig=` (SignedUrlService.fileContentUrl),
   * null — инициалы. Не `z.url()`: тот требует абсолютный URL и отбрасывал
   * живые payload с аватаром (ломал попапы чата, #880). Канон подписных
   * ссылок — строка, как у вложений (messageAttachmentSchema.url). */
  avatarUrl: z.string().nullable(),
  /** HR-статус сотрудника (`active` / `deactivated` / `invited`) для бейджа «Уволен» (#1686). */
  status: userStatusSchema.optional(),
});

export type UserRef = z.infer<typeof userRefSchema>;
