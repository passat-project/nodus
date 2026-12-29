import { stripMentionTokens, stripRichTextToPlain, ui } from '@nodus/contracts';

/** Форматирует ошибку отказа Tauri IPC-моста для журнала диагностики попапов (#811). */
export function formatBridgeError(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return 'bridge_error';
}

/** Собирает текст превью и флаг вложения для десктоп-попапа входящего сообщения. */
export function formatIncomingPopupPreview(incoming: {
  text: string;
  textFormat?: string | null;
  attachments?: { kind: string; previewKind?: string; mime: string }[];
}): { preview: string; previewAttachment: boolean } {
  const attachments = incoming.attachments ?? [];
  const text = (
    incoming.textFormat === 'markdown'
      ? stripRichTextToPlain(incoming.text)
      : stripMentionTokens(incoming.text)
  ).trim();
  if (text) return { preview: text.slice(0, 200), previewAttachment: false };
  if (attachments.length > 0) {
    return { preview: attachmentLabel(attachments, ui.desktop), previewAttachment: true };
  }
  return { preview: ui.chat.notificationEmpty, previewAttachment: false };
}

/** Извлекает строковый идентификатор из сырого payload (только для журнала решений; без текста/имён). */
export function rawId(payload: unknown, key: string): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : null;
}

/** Метка вложения для превью попапа: вид носителя + число (как Telegram).
 *  Голосовое — по `kind`, а не по `previewKind`: серверная классификация
 *  относит весь звук к медиапросмотрщику (`video`), и без этой ветки
 *  голосовое подписывалось «Видеозаписью» (#1293). */
export function attachmentLabel(
  attachments: { kind: string; previewKind?: string; mime: string }[],
  t: typeof ui.desktop,
): string {
  const first = attachments[0];
  if (!first) return t.attachmentFile;
  const mime = first.mime.toLowerCase();
  const label =
    first.kind === 'sticker'
      ? t.attachmentSticker
      : first.kind === 'voice'
        ? ui.chat.voice
        : first.previewKind === 'image'
          ? attachments.length > 1
            ? t.attachmentImages
            : t.attachmentImage
          : first.previewKind === 'video'
            ? t.attachmentVideo
            : first.previewKind === 'pdf'
              ? t.attachmentPdf
              : first.previewKind === 'office'
                ? t.attachmentOffice
                : mime.startsWith('audio/')
                  ? t.attachmentAudio
                  : t.attachmentFile;
  return attachments.length > 1 ? `${label} ×${attachments.length}` : label;
}

/** Аватар для мини-UI попапа: окно живёт в tauri-origine (index.html), поэтому
 * ОТНОСИТЕЛЬНЫЙ подписанный путь `/api/v1/files/…` там не резолвится (img →
 * onError → инициалы). Абсолютизируем против origin портала — exp/sig
 * сохраняются, CSP мини-UI `img-src https: http:` пускает (#880, замечание
 * валидатора). Уже абсолютный URL не меняется; null/undefined — инициалы. */
export function resolveAvatarUrl(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url, window.location.origin).href;
  } catch {
    return undefined;
  }
}
