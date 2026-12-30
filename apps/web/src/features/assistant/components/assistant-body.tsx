import { useCallback, useEffect, useRef } from 'react';
import { Zap } from 'lucide-react';
import { ErrorCode, ui, type AssistantMessage } from '@nodus/contracts';
import { toast } from 'sonner';

import { ApiError } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { ChatComposer } from '../../../shared/chat/chat-composer.js';
import { useChatDrafts } from '../../../shared/chat/chat-drafts.js';
import { focusComposerWhenFree } from '../../../shared/chat/composer-focus.js';
import { useScrollEndStore } from '../../../shared/chat/scroll-end-store.js';
import { currentSessionEpoch } from '../../../shared/lib/session-epoch.js';
import {
  clearPendingAttach,
  isRunStreamActive,
  mergeLiveMessage,
  recoverAssistantRun,
  stopRunStream,
  useAssistantMessages,
  useAssistantSessions,
  useCancelAssistantRun,
  useCreateAssistantSession,
  useIsRunActive,
  useSendAssistantMessage,
} from '../api/assistant-api.js';
import { assistantDraftKey, useAssistantStore } from '../model/assistant-store.js';
import { companyDayKey, isSameCompanyDay } from '../model/assistant-day.js';
import { useAssistantContext } from '../model/use-assistant-context.js';
import { AssistantBatchStrip } from './assistant-batch-strip.js';
import { AssistantBypassButton } from './assistant-bypass-button.js';
import { ASSISTANT_SCROLL_SCOPE } from '../model/assistant-scroll.js';
import { AssistantFeed } from './assistant-feed.js';
import { AssistantBodyHeader } from './assistant-body-header.js';
import { AssistantWelcome } from './assistant-welcome.js';
import { transcribeAssistantVoice } from '../api/assistant-voice-api.js';

const strings = ui.assistant;

/**
 * Тело окна ассистента (#895): шапка h-14 (калибр топбара) с глифом,
 * заголовком, названием сессии, пикером, «Новый диалог», «Стоп» и закрытием;
 * лента и композер — канон мессенджера.
 *
 * Данные — серверные (TanStack Query): сессии и история сохраняются после
 * перезагрузки. Живой ответ печатается из потока прогона; при первом
 * открытии панели показывается ПОСЛЕДНЯЯ сессия.
 */
export function AssistantBody() {
  const open = useAssistantStore((state) => state.open);
  const activeId = useAssistantStore((state) => state.activeId);
  const live = useAssistantStore((state) => state.live);
  const pending = useAssistantStore((state) => state.pending);
  const bypass = useAssistantStore((state) => state.bypass);
  const setActive = useAssistantStore((state) => state.setActive);
  const setOpen = useAssistantStore((state) => state.setOpen);
  const setPending = useAssistantStore((state) => state.setPending);
  const setBypass = useAssistantStore((state) => state.setBypass);
  const resetBypass = useAssistantStore((state) => state.resetBypass);

  const sessionsQuery = useAssistantSessions();
  const messagesQuery = useAssistantMessages(activeId);
  const createSession = useCreateAssistantSession();
  const sendMessage = useSendAssistantMessage();
  const cancelRun = useCancelAssistantRun();
  const running = useIsRunActive(activeId);
  const ctx = useAssistantContext();

  // Голосовой ввод (#1300): аудио уходит в self-hosted STT, в поле попадает
  // только текст. Специфичные ошибки — тостами, без потери черновика.
  const transcribeVoice = useCallback(
    async (file: File, durationMs: number, signal?: AbortSignal) => {
      try {
        const text = await transcribeAssistantVoice(file, durationMs, signal);
        if (!text.trim()) {
          toast.info(strings.voice.empty);
          return null;
        }
        return text;
      } catch (error) {
        const isAbortError = (error as { name?: string } | null)?.name === 'AbortError';
        // Молчим только при отмене внешним сигналом (размонтирование/смена
        // беседы); таймаут XHR тоже даёт AbortError, но его показываем тостом.
        if (isAbortError && signal?.aborted) return null;
        if (!isAbortError && error instanceof ApiError && error.code !== ErrorCode.INTERNAL_ERROR) {
          toastApiError(error);
        } else {
          toast.error(ui.chat.voiceTranscribeError);
        }
        return null;
      }
    },
    [],
  );

  const sessions = sessionsQuery.data?.items;
  const active = sessions?.find((session) => session.id === activeId) ?? null;
  const compactions = messagesQuery.data?.compactions ?? [];
  const base = mergeLiveMessage(messagesQuery.data?.items ?? [], live, activeId);
  const compacting = Boolean(live && live.sessionId === activeId && live.compacting);
  // Первый вопрос «Нового диалога»: сессии ещё нет, POST /sessions в полёте —
  // пузырь уже в ленте (I4: как в мессенджере, без ожидания сервера).
  const messages: AssistantMessage[] =
    pending && !live ? [...base, pendingAssistantMessage(pending)] : base;
  const empty = messages.length === 0;

  // Первое открытие панели и каждый новый календарный день компании
  // (Europe/Minsk): последний сегодняшний чат открываем, вчерашний — нет (#1489).
  const initialized = useRef(false);
  const checkedDayRef = useRef<string | null>(null);
  useEffect(() => {
    if (!open || sessionsQuery.isPending) return;
    const now = new Date();
    const today = companyDayKey(now);
    if (initialized.current && checkedDayRef.current === today) return;
    initialized.current = true;
    checkedDayRef.current = today;
    const transferBridgeDraft = (nextId: string | null) => {
      const { bridgeDraft, setBridgeDraft } = useAssistantStore.getState();
      if (!bridgeDraft) return;
      setBridgeDraft(null);
      const nextKey = assistantDraftKey(nextId);
      if (bridgeDraft.key !== nextKey) {
        const drafts = useChatDrafts.getState();
        if (drafts.drafts[bridgeDraft.key]?.text === bridgeDraft.text) {
          drafts.setText(bridgeDraft.key, '');
          drafts.setText(nextKey, bridgeDraft.text);
        }
        focusComposerWhenFree(nextKey);
      }
    };
    if (activeId) {
      const activeSession = sessions?.find((item) => item.id === activeId);
      if (
        activeSession &&
        !isSameCompanyDay(activeSession.lastMessageAt ?? activeSession.createdAt, now)
      ) {
        setActive(null);
        transferBridgeDraft(null);
        return;
      }
      useAssistantStore.getState().setBridgeDraft(null);
      return;
    }
    const latest = sessions?.[0];
    if (latest && isSameCompanyDay(latest.lastMessageAt ?? latest.createdAt, now)) {
      setActive(latest.id);
      transferBridgeDraft(latest.id);
      return;
    }
    useAssistantStore.getState().setBridgeDraft(null);
  }, [open, sessionsQuery.isPending, sessions, activeId, setActive]);

  // Закрытие окна не бросает прогон в фоне: поток закрывается, сервер
  // доведёт ответ и сохранит его (повторное открытие покажет результат).
  // Заодно сбрасывается отметка подхвата: панель, закрытая во время ответа,
  // обязана подписаться заново, иначе «печатается» замёрзнет навсегда.
  const recoveredRef = useRef<string | null>(null);
  useEffect(() => {
    if (!open) {
      stopRunStream();
      recoveredRef.current = null;
    }
    return () => {
      stopRunStream();
    };
  }, [open]);

  // Смена диалога сбрасывает отметку подхвата, чтобы при возврате
  // на незавершённый диалог лента заново подписалась на поток.
  useEffect(() => {
    recoveredRef.current = null;
  }, [activeId]);

  // Незавершённый прогон (закрыли окно/перезагрузили во время ответа):
  // последнее сообщение ещё `streaming` — подцепляемся к его потоку, иначе
  // лента навсегда осталась бы с пустым «печатается» без стопа и без текста.
  useEffect(() => {
    if (!open || !activeId || messagesQuery.isPending) return;
    // Смотрим СЕРВЕРНУЮ историю: `streaming` ставит сервер, а живой буфер —
    // следствие подхвата. Решает не буфер, а живой поток: окно закрывали —
    // поток оборван, буфер остался, и подписка нужна заново (#896, #1489).
    const last = messagesQuery.data?.items.at(-1);
    // Активный поток сам ведёт буфер — повторная подписка сбросила бы текст.
    if (isRunStreamActive()) return;
    // Прогон завершился, пока панель была закрыта: старый live-буфер (в т.ч.
    // зависший в compacting) обязан уступить сохранённому серверному ответу.
    if (
      last &&
      live &&
      live.sessionId === activeId &&
      live.runId === last.runId &&
      live.status === 'running' &&
      !last.streaming
    ) {
      useAssistantStore.getState().clearLive();
      return;
    }
    if (!last || last.role !== 'assistant' || !last.streaming || !last.runId) return;
    // Терминальный буфер открытой панели (done/error/cancelled) уже содержит
    // финальное состояние; повторный recover сбросил бы текст и подпись отмены.
    if (live?.runId === last.runId && live.status !== 'running') return;
    if (recoveredRef.current === last.runId) return;
    recoveredRef.current = last.runId;
    recoverAssistantRun(last.runId, activeId, last.id);
  }, [open, activeId, messagesQuery.isPending, messagesQuery.data, live]);

  const lastUserText =
    [...messages].reverse().find((message) => message.role === 'user')?.text ?? '';
  // Изолируем черновики по сессии (`assistant:<id>` / `assistant:new`),
  // чтобы при переключении диалогов и «Новом диалоге» текст не перетекал (#2039).
  const draftKey = assistantDraftKey(activeId);

  async function ask(text: string, onFail?: (targetSessionId: string | null) => void) {
    const prompt = text.trim();
    if (!prompt || compacting) return;
    const epoch = currentSessionEpoch();
    const initialActiveId = activeId;
    // Режим «без подтверждений» — снимок на ОТПРАВКУ: включённый байпас
    // действует для этого вопроса, даже если диалог создаётся сейчас
    // (ADR-0048; сброс режима — при смене диалога/закрытии окна).
    const bypassOn = useAssistantStore.getState().bypass;
    // Двойной клик по «Отправить» (и Enter дважды) не рождает второй прогон:
    // пока POST в полёте, повтор молча отбрасывается.
    if (sendMessage.isPending || createSession.isPending) return;
    let sessionId = activeId;
    if (!sessionId) {
      // Пузырь вопроса — ДО создания сессии: иначе первый вопрос ждал бы
      // сетевой ответ `POST /sessions` (замер 17.11: 89 мс против 16 мс).
      setPending(prompt);
      try {
        const session = await createSession.mutateAsync();
        if (currentSessionEpoch() !== epoch) return;
        // Если пользователь успел переключиться на другую сессию во время создания,
        // не перезаписываем выбранный им activeId.
        if (useAssistantStore.getState().activeId === initialActiveId) {
          setActive(session.id);
        }
        sessionId = session.id;
      } catch {
        if (currentSessionEpoch() !== epoch) return;
        setPending(null);
        onFail?.(null);
        return;
      }
      // НЕ сбрасываем pending здесь: между созданием сессии и стартом живого
      // буфера (onSuccess POST) лента иначе на миг пустела и вопрос «пропадал»
      // (замечание владельца 18.11). Пузырь держится, пока `live` не подхватит
      // его (условие `pending && !live`), затем уступает серверной строке.
    }
    // Один живой прогон на вкладку: новый вопрос останавливает предыдущий,
    // иначе старый прогон догорал бы на сервере без слушателя.
    const current = useAssistantStore.getState().live;
    if (current?.status === 'running' && current.sessionId === sessionId) {
      void cancelRun.mutateAsync(current.runId).catch(() => undefined);
    }
    // Канон мессенджера (вердикт 24.09): своя отправка видна ВСЕГДА — лента
    // докручивается к низу тем же каналом, что и в чате, даже если сотрудник
    // читал историю выше.
    useScrollEndStore.getState().request(ASSISTANT_SCROLL_SCOPE, 'smooth');
    sendMessage.mutate(
      {
        sessionId,
        text: prompt,
        context: {
          moduleId: ctx.moduleId,
          cardKind: ctx.cardKind,
          cardId: ctx.cardId,
        },
        bypass: bypassOn,
      },
      // Канон мессенджера #124/#248: поле очищается на сабмите (мгновенно,
      // модель Telegram), упавшая отправка возвращает текст в поле и снимает
      // временный пузырь первого вопроса.
      {
        onError: () => {
          // После смены пользователя/выхода черновик прошлой сессии не возвращаем.
          if (currentSessionEpoch() !== epoch) return;
          setPending(null);
          onFail?.(sessionId);
        },
      },
    );
  }

  function newChat() {
    // Уход из диалога не оставляет прогон сиротой на сервере.
    if (live?.status === 'running') void cancelRun.mutateAsync(live.runId).catch(() => undefined);
    setPending(null);
    stopRunStream();
    useAssistantStore.getState().clearLive();
    setActive(null);
    // Новый диалог — новый режим: байпас не наследуется.
    resetBypass();
  }

  function stop() {
    stopRunStream();
    clearPendingAttach();
    if (live) void cancelRun.mutateAsync(live.runId).catch(() => undefined);
    useAssistantStore.getState().finishLive('cancelled', undefined, live?.runId);
  }

  return (
    <>
      <AssistantBodyHeader
        activeTitle={active?.title}
        onNewChat={newChat}
        onClose={() => setOpen(false)}
      />
      <div className="chat-wallpaper flex min-h-0 flex-1 flex-col bg-chat-zone">
        {empty && !running ? (
          <AssistantWelcome hasCard={Boolean(ctx.cardKind)} onPick={(text) => void ask(text)} />
        ) : (
          <AssistantFeed
            key={activeId ?? 'new'}
            messages={messages}
            compactions={compactions}
            live={live}
            activeSessionId={activeId}
            onRetry={() => void ask(lastUserText)}
          />
        )}
        {/* Пачка карточек (#916): часть решена, часть ждёт — сотрудник видит
            это над композером и может вернуться к карточкам или продолжить. */}
        <AssistantBatchStrip messages={base} sessionId={activeId} busy={running} />
        {open ? (
          <ChatComposer
            placeholder={strings.composerPlaceholder}
            focusId={draftKey}
            attachmentsEnabled={false}
            stickersEnabled={false}
            urgentEnabled={false}
            /* Вердикт владельца 17.11.2026: смайлов нет — их слот занимает
                 микрофон; с #1300 это голосовой ввод с распознаванием в текст. */
            emojiPicker={false}
            voiceTranscribe={transcribeVoice}
            formattingEnabled={false}
            alwaysShowSend
            disabledPlaceholder={compacting ? strings.compactingComposerPlaceholder : null}
            running={running && !compacting}
            onStop={stop}
            stopLabel={strings.stop}
            leadingControl={
              <AssistantBypassButton
                active={bypass}
                onToggle={() => setBypass(!useAssistantStore.getState().bypass)}
              />
            }
            /* Пометка режима внутри островка (ADR-0048): «без подтверждений»
                 не прячется в иконке — сотрудник видит, что действия пойдут
                 сразу. */
            notice={
              bypass ? (
                <span className="flex items-center gap-1.5 px-1.5 pt-0.5 text-badge text-primary">
                  <Zap className="size-3 shrink-0" strokeWidth={2} />
                  {strings.bypassActive}
                </span>
              ) : null
            }
            onSubmit={(submit) => {
              const text = submit.text.trim();
              if (!text || compacting) return;
              const submitDraftKey = draftKey;
              useChatDrafts.getState().setText(submitDraftKey, '');
              void ask(text, (targetSessionId) => {
                const restoreKey =
                  targetSessionId && useAssistantStore.getState().activeId === targetSessionId
                    ? assistantDraftKey(targetSessionId)
                    : submitDraftKey;
                useChatDrafts.getState().restoreFailedSend(restoreKey, {
                  wireText: text,
                  reply: null,
                  urgent: false,
                  attachments: [],
                });
              });
            }}
          />
        ) : null}
      </div>
    </>
  );
}

/** Временный вопрос «Нового диалога»: та же форма, что у серверной строки,
 *  чтобы лента рисовала его каноничным пузырём без спецслучаев. */
function pendingAssistantMessage(pending: { text: string; at: number }): AssistantMessage {
  return {
    id: `pending-user-${pending.at}`,
    role: 'user',
    text: pending.text,
    reasoning: null,
    createdAt: new Date(pending.at).toISOString(),
    runId: null,
    streaming: false,
    errorCode: null,
    toolCalls: [],
    notes: [],
    workMs: null,
    actions: [],
    actionBatch: null,
  };
}
