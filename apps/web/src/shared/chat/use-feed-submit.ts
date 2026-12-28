import { useEffect, useRef } from 'react';
import type { ChatMessage } from '@nodus/contracts';

import { notifyLocalReadActivity } from '../socket/typing-emitter.js';
import { toSendVars, type ComposerSubmit } from './composer-submit.js';
import { useEditMessage } from './edit-message-mutation.js';
import { startMessageEdit, toEditVars } from './message-edit.js';
import { useSendChatMessage, type SendChatVars } from './send-message.js';
import { registerScopeSubmit } from './submit-registry.js';
import { isSystemLogKind } from './system-log-collapse.js';

/** Последнее своё сообщение для ↑-правки: живое, подтверждённое сервером
 *  (летящий темп seq=0 серверных команд не принимает, #243); стикеры (#1916),
 *  опросы и системные блоки не правятся; пересланная копия — только своего
 *  текста (#1072: чужие слова не правятся, сервер держит то же правило). */
export function findLastMine(
  items: readonly ChatMessage[],
  meId: string | undefined,
): ChatMessage | undefined {
  return [...items]
    .reverse()
    .find(
      (m) =>
        m.author.id === meId &&
        !m.deletedAt &&
        m.kind !== 'poll' &&
        !isSystemLogKind(m) &&
        !m.attachments.some((a) => a.kind === 'sticker') &&
        (!m.forwardedFrom || m.forwardedFrom.author.id === m.author.id) &&
        m.seq > 0,
    );
}

/**
 * Общий протокол хостов ленты (conversation-pane, thread-pane, channel-feed,
 * notes-pane): отправка/правка из композера, регистрация submit окна
 * вложений по scope и ↑-правка последнего своего. threadRootId — хост треда
 * (ответы уходят в тред).
 */
export function feedSendVars(
  submit: ComposerSubmit,
  threadRootId: string | null,
  scope: string,
): SendChatVars {
  const vars = toSendVars(submit);
  // Лента канала (#1027): корневые посты не отвечают цитатами — ответ
  // живёт в треде. Даже поднятый из черновика reply не должен дать
  // невидимый пост (channel-feed рендерит только replyToId === null).
  const base = scope.startsWith('feed:')
    ? { ...vars, replyToId: null, quoteText: null, reply: null }
    : vars;
  return threadRootId ? { ...base, threadRootId } : base;
}

export function useFeedSubmit({
  conversationId,
  scope,
  threadRootId = null,
  items,
  meId,
  beforeSend,
}: {
  conversationId: string;
  /** draftKey композера хоста (`conversation:<id>` / `feed:<id>` / `thread:<rootId>`). */
  scope: string;
  threadRootId?: string | null;
  /** Лента ↑-правки (у канала — корни постов); без неё ↑-правки нет. */
  items?: readonly ChatMessage[];
  meId?: string;
  /** Асинхронный пре-шаг перед отправкой нового сообщения (например, автоподключение наблюдателем в readOnly-задаче #456). */
  beforeSend?: () => Promise<void>;
}) {
  const send = useSendChatMessage(conversationId, scope);
  const edit = useEditMessage(conversationId, scope);
  const beforeSendRef = useRef(beforeSend);
  beforeSendRef.current = beforeSend;

  function sendVars(submit: ComposerSubmit): SendChatVars {
    return feedSendVars(submit, threadRootId, scope);
  }

  function handleSubmit(submit: ComposerSubmit) {
    if (submit.edit) {
      const vars = toEditVars(submit);
      if (vars) edit.mutate(vars);
      return;
    }
    // #1880: осознанная отправка сообщения/стикера/голосового сразу запускает
    // проверку видимых квитанций без ожидания 500–850 мс (для `AttachSendDialog`
    // модалка закроется и сработает немедленный пересчёт на снятии `covered`).
    notifyLocalReadActivity(conversationId, threadRootId);
    const vars = sendVars(submit);
    if (beforeSendRef.current) {
      void beforeSendRef.current().then(
        () => sendRef.current.mutate(vars),
        () => undefined,
      );
      return;
    }
    send.mutate(vars);
  }

  // Окно отправки вложений (#144): глобальный диалог шлёт через хук хоста —
  // оптимистичность/reply/идемпотентность в одном месте; реестр жив, пока
  // панель смонтирована (режим выделения композер размонтирует, панель —
  // нет). send/edit — новый объект каждый рендер, реестру нужен стабильный
  // колбэк: ref, перерегистрация только по scope (и треду). Правка через окно
  // (#188) маршрутизируется сюда же (editComposition — состав вложений окна).
  const sendRef = useRef(send);
  sendRef.current = send;
  const editRef = useRef(edit);
  editRef.current = edit;
  useEffect(
    () =>
      registerScopeSubmit(scope, async (submit) => {
        if (submit.edit) {
          const vars = toEditVars(submit);
          return vars ? editRef.current.mutateAsync(vars) : Promise.resolve();
        }
        if (beforeSendRef.current) await beforeSendRef.current();
        const vars = toSendVars(submit);
        return sendRef.current.mutateAsync(threadRootId ? { ...vars, threadRootId } : vars);
      }),
    [scope, threadRootId],
  );

  /** ↑ на пустом поле — правка последнего своего (шорткат Telegram). */
  function handleEditLast() {
    const message = items ? findLastMine(items, meId) : undefined;
    if (!message) return;
    startMessageEdit(scope, message);
  }

  return { handleSubmit, handleEditLast };
}
