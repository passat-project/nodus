import type { ChatMessage, VoiceTranscriptStatus } from '@nodus/contracts';

import { cid, mid } from './chat-ids.js';
import { isoAgo } from './dates.js';
import { userIds, userRef } from './users.js';

/** Детерминированная волна для демо-голосовых сообщений (64 столбика, 10..96). */
function demoWaveform(seed: number): number[] {
  const bars: number[] = [];
  for (let i = 0; i < 64; i += 1) {
    const wave =
      Math.sin((i + seed * 3) * 0.42) * 32 +
      Math.cos((i * 1.3 + seed) * 0.27) * 24 +
      Math.sin(i * 0.11 + seed) * 14 +
      46;
    bars.push(Math.max(10, Math.min(96, Math.round(wave))));
  }
  return bars;
}

/** Сборка демо-голосового сообщения в диалоге `cid(5)` для показа всех состояний (#1241). */
function voiceMsg(params: {
  n: number;
  author: string;
  createdAt: string;
  durationMs: number;
  listened: boolean;
  transcriptStatus: VoiceTranscriptStatus;
  transcriptText: string | null;
  seed: number;
}): ChatMessage {
  const { n, author, createdAt, durationMs, listened, transcriptStatus, transcriptText, seed } =
    params;
  return {
    id: mid(n),
    conversationId: cid(5),
    seq: n,
    clientMessageId: `demo-voice-${n}`,
    author: userRef(author),
    text: '',
    replyToId: null,
    reply: null,
    deletedAt: null,
    pinned: false,
    forwardedFrom: null,
    threadRootId: null,
    threadRepliesCount: 0,
    reactions: [],
    attachments: [
      {
        id: `90000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
        fileId: `91000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
        name: `voice-${n}.webm`,
        size: Math.round((durationMs / 1000) * 6_400),
        mime: 'audio/webm',
        kind: 'voice',
        url: null,
        thumbnailUrl: null,
        previewKind: 'video',
        pdfUrl: null,
        width: null,
        height: null,
        durationMs,
        waveform: demoWaveform(seed),
        listened,
        transcriptStatus,
        transcriptText,
      },
    ],
    editedAt: null,
    readAt: author === userIds.klimovich ? createdAt : null,
    readBy: [],
    urgent: false,
    mentionedUserIds: [],
    linkPreview: null,
    createdAt,
  };
}

/**
 * Демо-голосовые сообщения с транскрибацией (#1241) в диалоге `cid(5)` (Поломар):
 * покрывают все визуальные состояния для UI-чекпоинта в обеих темах:
 * входящее/исходящее `ready` (короткое и длинное), `pending`, `failed`,
 * пустой `ready` («Речь не распознана») и `none` (без STT).
 */
export const voiceDemoMessages: ChatMessage[] = [
  voiceMsg({
    n: 41,
    author: userIds.polomar,
    createdAt: isoAgo(0, 10, 45),
    durationMs: 18_000,
    listened: false,
    transcriptStatus: 'ready',
    transcriptText:
      'Александр, по входящему от «СтройЗаказчика» просят до пятницы подтвердить график по разделам ОВ и ВК.',
    seed: 1,
  }),
  voiceMsg({
    n: 42,
    author: userIds.klimovich,
    createdAt: isoAgo(0, 10, 38),
    durationMs: 48_000,
    listened: true,
    transcriptStatus: 'ready',
    transcriptText:
      'Хорошо, по разделу КР армирование плиты перекрытия мы уже согласовали, замечания по гидростатическому и динамическому давлению в сетях ВК инженеры закроют сегодня до 16:00. По электрическим сетям остался один узел ввода — как только смежники пришлют обновлённую схему, сразу оформим сводный ответ заказчику и приложим в карточку письма.',
    seed: 2,
  }),
  voiceMsg({
    n: 43,
    author: userIds.polomar,
    createdAt: isoAgo(0, 10, 30),
    durationMs: 12_000,
    listened: true,
    transcriptStatus: 'pending',
    transcriptText: null,
    seed: 3,
  }),
  voiceMsg({
    n: 44,
    author: userIds.klimovich,
    createdAt: isoAgo(0, 10, 22),
    durationMs: 27_000,
    listened: true,
    transcriptStatus: 'failed',
    transcriptText: null,
    seed: 4,
  }),
  voiceMsg({
    n: 45,
    author: userIds.polomar,
    createdAt: isoAgo(0, 10, 15),
    durationMs: 6_000,
    listened: true,
    transcriptStatus: 'ready',
    transcriptText: '',
    seed: 5,
  }),
  voiceMsg({
    n: 46,
    author: userIds.klimovich,
    createdAt: isoAgo(0, 10, 10),
    durationMs: 14_000,
    listened: true,
    transcriptStatus: 'none',
    transcriptText: null,
    seed: 6,
  }),
];
