import {
  attachmentPreviewKind,
  isPdfDerivativeCandidate,
  type MessageAttachment,
  type StickerMeta,
  type VoiceTranscriptStatus,
} from '@nodus/contracts';

import {
  DOCUMENT_URL_TTL_SECONDS,
  IMMUTABLE_MEDIA_BUCKET_SECONDS,
  SignedUrlService,
} from '../../../core/crypto/signed-url.service.js';

/**
 * DTO вложения сообщения — общий для ленты (MessageDtoMapper), витрины
 * беседы и карточек «Избранного». Выделено из message-dto.mapper (I5).
 */

/** Строка вложения для DTO (стикер — снапшот пака; голосовое — волна и задел транскрибации). */
export interface AttachmentDtoRow {
  id: string;
  fileId: string;
  name: string;
  size: number;
  mime: string;
  kind: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  waveform?: unknown;
  transcriptStatus?: string | null;
  transcriptText?: string | null;
  thumbFileId: string | null;
  stickerMeta?: unknown;
}

/** Извлечь валидный массив пиков звуковой волны из JSONB-колонки. */
function readWaveform(raw: unknown): number[] | null {
  if (!Array.isArray(raw)) return null;
  const peaks: number[] = [];
  for (const item of raw) {
    if (typeof item !== 'number' || !Number.isFinite(item)) return null;
    peaks.push(Math.max(0, Math.min(100, Math.round(item))));
  }
  return peaks.length > 0 ? peaks : null;
}

/** Сборка DTO вложения: подписанный url, вид по kind, снапшот стикера и голосовые поля.
 *  Если `opts.purged === true` (#1238), файл удалён администратором хранилища —
 *  ссылки обнуляются (никаких 404), клиент рисует заглушку «Файл удалён администратором». */
export function toAttachmentDto(
  a: AttachmentDtoRow,
  signedUrls: SignedUrlService,
  opts?: { listened?: boolean; purged?: boolean },
): MessageAttachment {
  const purged = opts?.purged === true;
  const stickerMeta = (a.stickerMeta as StickerMeta | null | undefined) ?? null;
  const previewKind = attachmentPreviewKind(a.name, a.mime);
  const voiceFields =
    a.kind === 'voice'
      ? {
          waveform: readWaveform(a.waveform),
          ...(opts?.listened !== undefined ? { listened: opts.listened } : {}),
          transcriptStatus: ((a.transcriptStatus as VoiceTranscriptStatus | null | undefined) ??
            'none') as VoiceTranscriptStatus,
          transcriptText: a.transcriptText ?? null,
        }
      : {};
  return {
    id: a.id,
    fileId: a.fileId,
    name: a.name,
    size: a.size,
    mime: a.mime,
    kind: a.kind as 'image' | 'video' | 'voice' | 'file' | 'sticker',
    // SEC-07: для документов (`kind === 'file'`) — короткий TTL (30 мин),
    // для неизменяемых стикеров — суточный бакет 24 ч (#1431), для приватных
    // фото/видео/голосовых — штатный 1-часовой бакет (ADR-0013).
    url: purged
      ? ''
      : signedUrls.fileContentUrl(
          a.fileId,
          a.kind === 'file'
            ? { ttlSeconds: DOCUMENT_URL_TTL_SECONDS }
            : a.kind === 'sticker'
              ? { bucketSeconds: IMMUTABLE_MEDIA_BUCKET_SECONDS }
              : undefined,
        ),
    // Серверное превью-дериват (#150): неизменяемый WebP, суточный бакет (#1431).
    thumbnailUrl:
      !purged && a.thumbFileId
        ? signedUrls.fileContentUrl(a.thumbFileId, {
            bucketSeconds: IMMUTABLE_MEDIA_BUCKET_SECONDS,
          })
        : null,
    // Маршрут просмотрщика и fallback-ссылка (#139): подпись детерминирована
    // от fileId — pdfUrl выдаётся КОНВЕРТИРУЕМЫМ офисным без похода в БД
    // (таблицы не конвертятся — спека), неготовая производная отвечает 404.
    previewKind,
    pdfUrl:
      !purged && previewKind === 'office' && isPdfDerivativeCandidate(a.name)
        ? signedUrls.fileDerivativeUrl(a.fileId, 'pdf')
        : null,
    width: a.width,
    height: a.height,
    durationMs: a.durationMs,
    ...voiceFields,
    ...(a.kind === 'sticker' && stickerMeta ? { sticker: stickerMeta } : {}),
    ...(purged ? { purged: true } : {}),
  };
}
