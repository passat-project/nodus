import { z } from 'zod';

/** Классификация маршрута просмотрщика файла на сервере (#139, #1833). */
export const attachmentPreviewKindSchema = z.enum(['office', 'pdf', 'image', 'video', 'file']);

/**
 * Ответ `GET /api/v1/files/:id/view` (#1833): метаданные и подписанные URL
 * для открытия файла во встроенном просмотрщике (выдаётся только после проверки
 * прав доступа `OfficeSessionService.resolveAccess`).
 */
export const fileViewResponseSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  mime: z.string(),
  size: z.number().int().nonnegative(),
  url: z.string().min(1),
  previewKind: attachmentPreviewKindSchema,
  pdfUrl: z.string().min(1).nullable().optional(),
});
export type FileViewResponse = z.infer<typeof fileViewResponseSchema>;
