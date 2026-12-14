import { RotateCcw } from 'lucide-react';
import { useRef } from 'react';
import {
  ui,
  type AssistantAction,
  type AssistantMessage,
  type AssistantNote,
  type AssistantToolCall,
} from '@nodus/contracts';
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@nodus/ui/components/message-scroller';
import { cn } from '@nodus/ui/lib/utils';

import { useAuthStore } from '../../../shared/auth-store.js';
import { ChatMessageItem } from '../../../shared/chat/chat-message.js';
import { ScrollEndResponder } from '../../../shared/chat/scroll-end-responder.js';
import { useIncomingFollow } from '../../../shared/chat/use-incoming-follow.js';
import { AssistantActionBatchBar } from './assistant-action-batch.js';
import { AssistantActionCard } from './assistant-action-card.js';
import { AssistantMarkdown } from './assistant-markdown.js';
import { AssistantMessageMenu } from './assistant-message-menu.js';
import { DayBubble } from '../../../shared/chat/day-bubble.js';
import { DayChip } from '../../../shared/chat/day-chip.js';
import {
  buildMessageRuns,
  formatDayLabel,
  type MessageRun,
} from '../../../shared/chat/message-groups.js';
import { MessageRunView } from '../../../shared/chat/message-run.js';
import { BotIcon } from '../../../shared/ui/bot-icon.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { usePersonAvatarUrl } from '../../../shared/ui/use-person-avatar-url.js';
import type { AssistantLiveRun } from '../model/assistant-store.js';
import { batchFor, groupActionsByMessage } from '../model/assistant-batch-state.js';
import { toChatMessage } from '../model/assistant-messages.js';
import { ASSISTANT_SCROLL_SCOPE } from '../model/assistant-scroll.js';
import { useStickyBottom } from '../model/use-sticky-bottom.js';
import { AssistantEntityLinks } from './assistant-tool-rows.js';
import { AssistantWorkLog } from './assistant-work-log.js';

const strings = ui.assistant;

/** Глиф ассистента — РОБОТ (не Sparkles, вердикт владельца 16.11.2026;
 *  после #1038 у «Что нового» иконки нет — звёздочки остаются за ИИ):
 *  индиго-подложка единственного акцента действия; в ленте круглый, как
 *  аватары серии, в списках — плашка. */
export function AssistantGlyph({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'flex shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary',
        className,
      )}
    >
      <BotIcon className="size-4" />
    </span>
  );
}

/** Точки «думает»: до первого токена (модель может молчать несколько секунд). */
function TypingDots() {
  return (
    <span
      role="status"
      aria-label={strings.thinking}
      className="flex items-center gap-1 px-1 py-1.5"
    >
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="size-1.5 animate-pulse rounded-full bg-muted-foreground/60"
          style={{ animationDelay: `${i * 200}ms` }}
        />
      ))}
    </span>
  );
}

/** Сегмент ленты: серия реплик одного автора + ход работы над ответом. */
interface Segment {
  run: MessageRun;
  tools: AssistantToolCall[];
  /** Промежуточные реплики хода работы (#1422): не пузыри. */
  notes: AssistantNote[];
  /** Длительность работы над ответом — в свёрнутую строку хода. */
  workMs: number | null;
  /** Карточки действий хода (Ф2): подтверждение/результат записи. */
  actions: AssistantAction[];
  reasoning: string | null;
  streaming: boolean;
  errorCode: string | null;
  /** Текст для пузыря: упавший прогон без текста показывает только строку
   *  ошибки с «Повторить», а не пустой пузырь с временем. */
  visible: boolean;
  showDay: boolean;
}

/** Автор-сотрудник для пузырей «справа»: id нужен для группировки. */
function meOf(meId: string | undefined) {
  return meId ? ({ id: meId, displayName: ui.common.you, avatarUrl: null } as const) : null;
}

/** Разбиение ленты на сегменты: ассистентский ход с вызовами, репликами или
 *  размышлениями начинается с хода работы, затем пузыри ответа. */
function buildSegments(messages: readonly AssistantMessage[], meId: string | undefined): Segment[] {
  const groups: AssistantMessage[][] = [];
  for (const message of messages) {
    const preamble =
      message.role === 'assistant' &&
      (message.toolCalls.length > 0 || message.notes.length > 0 || Boolean(message.reasoning));
    const current = groups.at(-1);
    const sameAuthor = current?.at(-1)?.role === message.role;
    if (!current || !sameAuthor || preamble) groups.push([message]);
    else current.push(message);
  }
  return groups.map((group, index) => {
    const runs = buildMessageRuns(
      group.map((message) => toChatMessage(message, meOf(meId))),
      meId,
    );
    const first = group[0]!;
    const previous = groups[index - 1]?.at(-1);
    return {
      run: runs[0]!,
      tools: first.role === 'assistant' ? first.toolCalls : [],
      notes: first.role === 'assistant' ? first.notes : [],
      workMs: first.role === 'assistant' ? first.workMs : null,
      actions: group.flatMap((message) => message.actions),
      reasoning: first.role === 'assistant' ? first.reasoning : null,
      streaming: group.some((message) => message.streaming),
      errorCode: group.find((message) => message.errorCode)?.errorCode ?? null,
      visible: group.some((message) => message.text.trim().length > 0),
      showDay: previous
        ? new Date(previous.createdAt).toDateString() !== new Date(first.createdAt).toDateString()
        : true,
    };
  });
}

/**
 * Лента диалога (#895): канон мессенджера (серии, пузыри, чип дня) + ход
 * работы агента над ответом (вызовы, реплики, размышления), который после
 * ответа сворачивается в одну строку (#1422).
 */
export function AssistantFeed({
  messages,
  live,
  activeSessionId,
  onRetry,
}: {
  messages: readonly AssistantMessage[];
  live: AssistantLiveRun | null;
  activeSessionId: string | null;
  onRetry: () => void;
}) {
  // Скролл — ТОТ ЖЕ примитив, что у мессенджера (канон лент): догон
  // входящих/стрима, pre-paint компенсация роста и «у низа» решаются его
  // машиной состояний, а не самодельными эффектами. Своя отправка просит
  // догон через scroll-end-store (как композер чата).
  const viewportRef = useRef<HTMLDivElement>(null);
  useStickyBottom(viewportRef);
  const me = useAuthStore((state) => state.user);
  const myAvatarUrl = usePersonAvatarUrl(me?.id);
  const showLive = Boolean(live && live.sessionId === activeSessionId);
  const segments = buildSegments(messages, me?.id);
  // Догон смотрит только на «последняя строка — не моя»: полная форма
  // ChatMessage здесь не нужна (id + автор).
  const followItems = messages.map((message) => ({
    id: message.id,
    author: { id: message.role === 'user' ? (me?.id ?? 'me') : 'assistant' },
  }));
  useIncomingFollow({
    scope: ASSISTANT_SCROLL_SCOPE,
    items: followItems,
    meId: me?.id,
    viewportRef,
    enabled: true,
    // Панель ассистента сама регистрируется в `modal-layers`, поэтому для
    // собственной ленты игнорируем проверку перекрытия модальным слоем (#1516).
    ignoreModalLayer: true,
  });

  return (
    <MessageScrollerProvider autoScroll>
      <ScrollEndResponder scope={ASSISTANT_SCROLL_SCOPE} />
      <MessageScroller className="min-h-0 flex-1">
        <MessageScrollerViewport ref={viewportRef}>
          <MessageScrollerContent className="gap-3 px-3 py-3">
            {segments.map((segment) => (
              <div key={segment.run.first.id} className="flex flex-col gap-1.5">
                {segment.showDay ? (
                  <DayChip label={formatDayLabel(segment.run.first.createdAt)} />
                ) : null}
                <AssistantWorkLog
                  reasoning={segment.reasoning}
                  notes={segment.notes}
                  tools={segment.tools}
                  streaming={segment.streaming}
                  workMs={segment.workMs}
                />
                {segment.actions.length > 0 ? (
                  <div className="mb-1.5 flex flex-col gap-2 pl-9">
                    {groupActionsByMessage(segment.actions).map(([messageId, actions]) => (
                      // Якорь «К карточкам» липкой строки: существует и для
                      // одиночной карточки, у которой полосы пачки нет.
                      <div
                        key={messageId}
                        data-assistant-batch={messageId}
                        className="flex flex-col gap-1.5"
                      >
                        <AssistantActionBatchBar
                          messageId={messageId}
                          sessionId={activeSessionId}
                          batch={batchFor(messageId, actions, messages)}
                        />
                        {actions.map((action) => (
                          <AssistantActionCard
                            key={action.id}
                            action={action}
                            sessionId={activeSessionId}
                          />
                        ))}
                      </div>
                    ))}
                  </div>
                ) : null}
                {segment.visible ? (
                  <MessageRunView
                    run={segment.run}
                    showName={false}
                    // Узкая колонка диалога с ИИ: сотрудник справа, агент слева
                    // (конвенция харнесов, вердикт владельца 17.11.2026).
                    align="both"
                    renderAvatar={(run) =>
                      run.mine ? (
                        <PersonAvatar
                          name={me?.displayName ?? strings.meFallback}
                          avatarUrl={myAvatarUrl}
                          className="size-7"
                        />
                      ) : (
                        <AssistantGlyph className="size-7 rounded-full" />
                      )
                    }
                    renderItem={(message, attrs) => (
                      <AssistantMessageMenu message={message}>
                        <div style={attrs.style} className="min-w-0">
                          <ChatMessageItem
                            message={message}
                            mine={segment.run.mine}
                            avatarSlot="none"
                            tail={attrs.tail}
                            reactionsHidden
                            receiptsHidden
                            align="both"
                            // Ответ агента — Markdown (ADR-0045, #897); вопрос
                            // сотрудника остаётся простым текстом, как в мессенджере.
                            textSlot={
                              segment.run.mine ? undefined : (
                                <AssistantMarkdown text={message.text} />
                              )
                            }
                          />
                        </div>
                      </AssistantMessageMenu>
                    )}
                  />
                ) : null}
                {/* Навигация — ДЕЙСТВИЕ под ответом, не строка вызова (вердикт
                владельца 17.11.2026: в туле карточку не открывают). */}
                <AssistantEntityLinks tools={segment.tools} />
                {segment.errorCode ? (
                  <div className="flex items-center gap-2 pl-9 text-label text-destructive">
                    <span>{errorText(segment.errorCode)}</span>
                    <button
                      type="button"
                      onClick={onRetry}
                      className="inline-flex items-center gap-1 text-primary hover:underline"
                    >
                      <RotateCcw className="size-3" />
                      {strings.retry}
                    </button>
                  </div>
                ) : null}
              </div>
            ))}
            {showLive && live && live.status === 'running' ? (
              <div className="flex items-end gap-2">
                <AssistantGlyph className="size-7 rounded-full" />
                <div className="rounded-2xl bg-bubble-in px-2.5">
                  <TypingDots />
                </div>
              </div>
            ) : null}
            {showLive && live && live.status === 'cancelled' ? (
              <div className="pl-9 text-label text-muted-foreground">{strings.cancelled}</div>
            ) : null}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <DayBubble viewportRef={viewportRef} />
      </MessageScroller>
    </MessageScrollerProvider>
  );
}

/** Человеческий текст ошибки прогона по коду (UI не показывает коды). */
export function errorText(code: string): string {
  const known = strings.errors as Record<string, string | undefined>;
  return known[code] ?? strings.errors.internal;
}
