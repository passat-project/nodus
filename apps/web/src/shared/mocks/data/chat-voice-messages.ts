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
  voiceMsg({
    n: 47,
    author: userIds.polomar,
    createdAt: isoAgo(0, 10, 4),
    durationMs: 342_000,
    listened: false,
    transcriptStatus: 'ready',
    transcriptText:
      'Александр, записываю подробный разбор итогов сегодняшнего технического совещания по главному корпусу, чтобы ничего не потерялось до отправки протокола заказчику.\n\n' +
      'Первый блок — конструкции и раздел КР. По осям 4–7 проверили расчётную схему плиты перекрытия на отметке +7.200 после переноса приточной установки на кровлю. Запас по прочности проходит, но по трещиностойкости в зоне опирания на колонны ряда В нужно добавить верхнюю дополнительную арматуру диаметром 16 миллиметров с шагом 150. Конструкторы уже внесли правки в модель Revit, завтра к 11:00 выгрузят обновлённые чертежи в папку согласования и обновят спецификацию стали.\n\n' +
      'Второй блок — отопление, вентиляция и сети ВК. Главный вопрос заказчика касался гидравлической увязки и динамического давления в контуре теплоснабжения производственного участка. Инженеры ОВ пересчитали потери на регулирующих клапанах и подобрали балансировочную арматуру с запасом 15 процентов. По разделу ВК убрали пересечение магистрального водопровода с кабельным лотком в коридоре второго этажа — опустили отметку трубы на 120 миллиметров, в свободный габарит потолка всё помещается без снижения высоты помещения.\n\n' +
      'Третий блок — электрические сети и автоматизация. Смежники подтвердили, что по вводно-распределительному устройству ВРУ-2 мощность резервной линии достаточна, но просят до конца недели прислать актуальные задания от технологов по пусковым токам насосной группы. Без этих цифр они не могут закрыть селективность автоматов и выдать однолинейную схему на подпись ГИПу.\n\n' +
      'Четвёртый блок — сроки и взаимодействие со «СтройЗаказчиком». Договорились, что промежуточный пакет ответов по замечаниям экспертизы отправляем в четверг до 17:00 официальным письмом через канцелярию, а сводную 3D-модель для проверки коллизий выкладываем в общую среду в пятницу утром. От вас нужно только подтвердить финальный состав ответственных по каждому разделу и решить, включаем ли в это письмо корректировку графика выдачи рабочей документации по наружным сетям или выносим её отдельным допсоглашением на следующей неделе.',
    seed: 7,
  }),
];
