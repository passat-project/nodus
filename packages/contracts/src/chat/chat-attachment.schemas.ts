import { z } from 'zod';

import { stickerMetaSchema } from './sticker.schemas.js';

/** Вложение сообщения (#150, #250, #1172): вид, ссылки, геометрия,
 *  длительность медиа, волна и задел под транскрибацию голосовых. Живёт рядом
 *  с переименованием вложения — оба контракта про файлы сообщения (I5). */
export const voiceTranscriptStatusSchema = z.enum(['none', 'pending', 'ready', 'failed']);
export type VoiceTranscriptStatus = z.infer<typeof voiceTranscriptStatusSchema>;

/** Нормализованные пики звуковой волны (0..100, до 128 столбиков, #1172). */
export const voiceWaveformSchema = z.array(z.number().int().min(0).max(100)).max(128);

export const messageAttachmentSchema = z.object({
  id: z.uuid(),
  /** Файл модуля files (сессия просмотра/версии, #138); plain UUID (I3). */
  fileId: z.uuid(),
  name: z.string().min(1),
  size: z.number().int().min(0),
  mime: z.string().min(1),
  /** Явный вид, не из mime: image — галерея, video — медиа-плитка с постером
   *  (#250), voice — голосовой пузырь с волной (#1172), file — чип,
   *  sticker — стикер-глиф без пузыря (#143). */
  kind: z.enum(['image', 'video', 'voice', 'file', 'sticker']),
  /** Метаданные стикера (только kind='sticker'): пак для поповера «Добавить
   *  пак» и рендер без доп-запроса; снапшот на момент отправки (#143). */
  sticker: stickerMetaSchema.nullish(),
  /** Адрес оригинала (в проде — MinIO через StorageDriver, I13). */
  url: z.string().nullable(),
  /** Превью для галереи (null у файлов и голосовых). */
  thumbnailUrl: z.string().nullable(),
  /** Маршрут просмотрщика (#139): office | pdf | image | video | file —
   * серверная классификация (mime/расширению клиента не доверяем). */
  previewKind: z.enum(['office', 'pdf', 'image', 'video', 'file']),
  /** PDF-копия офисного документа (конвейер производных #139): fallback-
   * просмотр при выключенном/лежащем ONLYOFFICE; null — не готова/не офис. */
  pdfUrl: z.string().nullable(),
  /** Габариты изображения: резерв бокса до загрузки (лента без сдвига). */
  width: z.number().int().min(0).nullable(),
  height: z.number().int().min(0).nullable(),
  /** Длительность видео или голосового (мс, #250, #1172): клиент — подсказка,
   *  ffprobe — авторитетно; optional у старых событий/фикстур. */
  durationMs: z.number().int().min(0).nullable().optional(),
  /** Пики звуковой волны голосового (0..100, #1172): мгновенный рендер без
   *  декодирования файла в ленте; null/undefined у не-голосовых вложений. */
  waveform: voiceWaveformSchema.nullable().optional(),
  /** Личный статус прослушивания голосового для текущего зрителя (#1172):
   *  false — горит точка «не прослушано»; для своих сообщений всегда true. */
  listened: z.boolean().optional(),
  /** Задел под будущую транскрибацию (I13, #1172): статус и текст расшифровки. */
  transcriptStatus: voiceTranscriptStatusSchema.optional(),
  transcriptText: z.string().nullable().optional(),
  /** Файл перемещён в корзину или физически удалён администратором (#1238):
   *  лента рендерит спокойную заглушку вместо битого превью/404. */
  purged: z.boolean().optional(),
});

export type MessageAttachment = z.infer<typeof messageAttachmentSchema>;

/** Переименование вложения (#146/#188): имя файла окна. Расширение правит
 *  только UI (защита от случайной поломки), сервер принимает любое имя
 *  1–255 символов — как у имён файлов. Общая форма отправки и правки
 *  сообщения: тело окна одно, меняется лишь маршрут применения. */
export const attachmentRenameSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(200),
});

export type AttachmentRename = z.infer<typeof attachmentRenameSchema>;

/** POST /chat/conversations/:id/messages/:messageId/attachments/:attachmentId/transcribe —
 *  повторный запуск транскрибации голосового после ошибки (`failed` → `pending`, #1241).
 *  Если расшифровка уже завершилась к моменту запроса, сервер возвращает `ready`
 *  вместе с текстом, чтобы клиент мог применить результат без лишнего рефетча. */
export const voiceTranscribeRetryResultSchema = z.object({
  attachmentId: z.uuid(),
  transcriptStatus: voiceTranscriptStatusSchema,
  transcriptText: z.string().nullable().optional(),
});

export type VoiceTranscribeRetryResult = z.infer<typeof voiceTranscribeRetryResultSchema>;
