import { REALTIME_EVENTS } from '@nodus/contracts';

import { markComposerInteraction } from '../attention/attention-store.js';
import { getChatSocket } from './socket-client.js';
import { typingKey } from './typing-store.js';

/**
 * «Печатает…» от композера (#104, #1638): клиентский троттл 2 с (серверный — 3 с);
 * событие эфемерное, в БД не попадает. Работает только в подключённой беседе
 * (gateway игнорирует не-присоединённые). threadRootId (раунд 3) — печать в
 * трэде: индикатор увидит шапка окна треда, список бесед — нет.
 *
 * Дополнительно (#1638): факт реального набора в композере будит состояние
 * внимания (`markComposerInteraction`) и уведомляет локальных подписчиков
 * (`subscribeLocalTyping`), чтобы видимые сообщения сразу получили квитанцию
 * «Просмотрено» без ожидания 500 мс троттла и без расхождения с «печатает…».
 */
const EMIT_THROTTLE_MS = 2_000;
/** Короткий троттл локального триггера прочтения (мс): первый символ срабатывает мгновенно,
 *  а дальнейшая печать не вызывает синхронный `getBoundingClientRect()` на каждый keystroke (#1638). */
const LOCAL_TYPING_THROTTLE_MS = 750;
const lastEmitAt = new Map<string, number>();
const lastLocalAt = new Map<string, number>();

type LocalTypingListener = (conversationId: string, threadRootId: string | null) => void;
/** Подписчики на локальный набор текста в композере (датчик прочтения ленты, #1638). */
const localTypingListeners = new Set<LocalTypingListener>();

/** Подписывается на локальное событие набора текста в композере беседы/треда (#1638). */
export function subscribeLocalTyping(listener: LocalTypingListener): () => void {
  localTypingListeners.add(listener);
  return () => {
    localTypingListeners.delete(listener);
  };
}

/**
 * Сбрасывает локальный 750-мс троттл триггера прочтения для беседы/треда (#1880):
 * вызывается при появлении нового сообщения в открытой ленте, чтобы следующий
 * символ ответа сразу отправил квитанцию без ожидания остатка окна.
 */
export function resetLocalTypingThrottle(
  conversationId: string,
  threadRootId?: string | null,
): void {
  lastLocalAt.delete(typingKey(conversationId, threadRootId));
}

/** Вычищает протухшие отметки локального троттла и фиксирует текущее время для ключа. */
function markLocalTypingTimestamp(key: string, now: number): void {
  for (const [staleKey, at] of lastLocalAt) {
    if (now - at >= LOCAL_TYPING_THROTTLE_MS) lastLocalAt.delete(staleKey);
  }
  lastLocalAt.set(key, now);
}

/**
 * Немедленный локальный сигнал осознанного действия в открытой беседе/треде
 * без отправки WS `chat.typing` (#1880): отправка сообщения, стикера, файла
 * или пересылки сразу пересчитывает видимые квитанции через `useFeedViewportRead`.
 */
export function notifyLocalReadActivity(
  conversationId: string,
  threadRootId?: string | null,
): void {
  const key = typingKey(conversationId, threadRootId);
  markLocalTypingTimestamp(key, Date.now());
  markComposerInteraction();
  const normalizedRoot = threadRootId ?? null;
  for (const listener of [...localTypingListeners]) {
    listener(conversationId, normalizedRoot);
  }
}

export function emitTyping(conversationId: string, threadRootId?: string | null): void {
  const key = typingKey(conversationId, threadRootId);
  const now = Date.now();
  // Первый символ сразу будит внимание и даёт датчику прочтения отправить квитанцию,
  // а частые нажатия в окне 750 мс пропускаются без лишних layout-проходов (#1638).
  if (now - (lastLocalAt.get(key) ?? 0) >= LOCAL_TYPING_THROTTLE_MS) {
    markLocalTypingTimestamp(key, now);
    markComposerInteraction();
    const normalizedRoot = threadRootId ?? null;
    for (const listener of [...localTypingListeners]) {
      listener(conversationId, normalizedRoot);
    }
  }
  const socket = getChatSocket();
  if (!socket?.connected) {
    return;
  }
  const last = lastEmitAt.get(key) ?? 0;
  if (now - last < EMIT_THROTTLE_MS) {
    return;
  }
  // Отметки старше окна троттла ничего не значат (отсутствие = «можно слать»):
  // вычищаем их на каждом пропущенном эмите — карта не растёт бессрочно по
  // всем беседам/тредам сессии, поведение троттла не меняется.
  for (const [staleKey, at] of lastEmitAt) {
    if (now - at >= EMIT_THROTTLE_MS) lastEmitAt.delete(staleKey);
  }
  lastEmitAt.set(key, now);
  socket.emit(REALTIME_EVENTS.TYPING, {
    conversationId,
    ...(threadRootId ? { threadRootId } : {}),
  });
}
