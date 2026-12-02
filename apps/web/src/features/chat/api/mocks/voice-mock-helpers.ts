import type { ChatMessage, MessageAttachment } from '@nodus/contracts';

/**
 * Хелперы MSW-моков голосовых сообщений (#1172): сборка `MessageAttachment`
 * из multipart-формы (вынесено из `chat-mutation-handlers.ts`, I5).
 */
export function buildMockAttachment(form: FormData, file: File): MessageAttachment {
  const previewUrl = form.get('previewUrl');
  const width = Number(form.get('width'));
  const height = Number(form.get('height'));
  const isVoice = form.get('kind') === 'voice';
  const isImage = !isVoice && file.type.startsWith('image/');
  const isVideo = !isVoice && file.type.startsWith('video/');
  const durationRaw = Number(form.get('durationMs'));
  const waveformRaw = form.get('waveform');
  let waveform: number[] | null = null;
  if (isVoice && typeof waveformRaw === 'string') {
    try {
      const parsed: unknown = JSON.parse(waveformRaw);
      if (Array.isArray(parsed)) {
        waveform = parsed.filter((n): n is number => typeof n === 'number');
      }
    } catch {
      waveform = null;
    }
  }
  return {
    id: crypto.randomUUID(),
    fileId: crypto.randomUUID(),
    name: file.name,
    size: file.size,
    mime: file.type || 'application/octet-stream',
    kind: isVoice ? 'voice' : isImage ? 'image' : isVideo ? 'video' : 'file',
    url: typeof previewUrl === 'string' && previewUrl ? previewUrl : null,
    thumbnailUrl: isImage && typeof previewUrl === 'string' ? previewUrl : null,
    previewKind: isImage ? 'image' : isVideo || isVoice ? 'video' : 'file',
    pdfUrl: null,
    width: (isImage || isVideo) && Number.isFinite(width) && width > 0 ? Math.round(width) : null,
    height:
      (isImage || isVideo) && Number.isFinite(height) && height > 0 ? Math.round(height) : null,
    durationMs:
      (isVideo || isVoice) && Number.isFinite(durationRaw) && durationRaw >= 0
        ? Math.round(durationRaw)
        : null,
    ...(isVoice
      ? {
          waveform,
          listened: true,
          transcriptStatus: 'none' as const,
          transcriptText: null,
        }
      : {}),
  };
}

/** Пометить голосовые вложения мок-сообщения прослушанными. */
export function markMockVoiceListened(message: ChatMessage): void {
  for (const att of message.attachments) {
    if (att.kind === 'voice') att.listened = true;
  }
}
