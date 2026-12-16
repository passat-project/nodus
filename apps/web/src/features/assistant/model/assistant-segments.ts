import {
  ui,
  type AssistantAction,
  type AssistantMessage,
  type AssistantNote,
  type AssistantToolCall,
} from '@nodus/contracts';

import { buildMessageRuns, type MessageRun } from '../../../shared/chat/message-groups.js';
import { toChatMessage } from './assistant-messages.js';

/** Сегмент ленты: серия реплик одного автора + ход работы. */
export interface Segment {
  run: MessageRun;
  lastMessageId: string;
  tools: AssistantToolCall[];
  notes: AssistantNote[];
  workMs: number | null;
  actions: AssistantAction[];
  reasoning: string | null;
  streaming: boolean;
  errorCode: string | null;
  visible: boolean;
  showDay: boolean;
}

/** Автор-сотрудник для пузырей «справа»: id нужен для группировки. */
function meOf(meId: string | undefined) {
  return meId ? ({ id: meId, displayName: ui.common.you, avatarUrl: null } as const) : null;
}

/**
 * Разбиение ленты на сегменты (#1489): ассистентский ход с вызовами,
 * репликами или размышлениями начинается с хода работы; сжатие контекста
 * после `afterMessageId` разрывает серию, чтобы чип встал на своё место.
 */
export function buildSegments(
  messages: readonly AssistantMessage[],
  meId: string | undefined,
  compactionAfterIds: ReadonlySet<string>,
): Segment[] {
  const groups: AssistantMessage[][] = [];
  for (const message of messages) {
    const preamble =
      message.role === 'assistant' &&
      (message.toolCalls.length > 0 || message.notes.length > 0 || Boolean(message.reasoning));
    const current = groups.at(-1);
    const sameAuthor = current?.at(-1)?.role === message.role;
    const splitByCompaction = current?.at(-1) ? compactionAfterIds.has(current.at(-1)!.id) : false;
    if (!current || !sameAuthor || preamble || splitByCompaction) groups.push([message]);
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
      lastMessageId: group.at(-1)!.id,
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
