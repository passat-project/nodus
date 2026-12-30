import {
  MESSAGE_TEXT_MAX_LENGTH,
  type AssistantAction,
  type AssistantActionField,
  type AssistantActionState,
  type AssistantMemory,
  type AssistantCompaction,
  type AssistantMessage,
  type AssistantRun,
  type AssistantSession,
  type AssistantToolCall,
} from '@nodus/contracts';

import type {
  ActionRow,
  ContextCheckpointRow,
  MemoryRow,
  MessageRow,
  RunRow,
  SessionRow,
  ToolCallRow,
} from './assistant.repository.js';

/**
 * Маппинг строк БД в контракты `@nodus/contracts` (эпик #889): сервис не
 * отдаёт ORM-строки наружу — только DTO контракта, поэтому формат ответа
 * API не меняется от правки схемы БД.
 */

export function toSessionDto(row: SessionRow): AssistantSession {
  return {
    id: row.id,
    title: row.title.trim() || 'Новый диалог',
    archived: row.archivedAt !== null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    lastMessageAt: row.lastMessageAt?.toISOString() ?? null,
    messageCount: row.messageCount,
  };
}

export function toToolCallDto(row: ToolCallRow): AssistantToolCall {
  return {
    id: row.id,
    toolId: row.toolId,
    title: row.title || row.toolId,
    step: row.step,
    status: row.status === 'done' ? 'done' : row.status === 'error' ? 'error' : 'running',
    args: isRecord(row.args) ? row.args : null,
    resultPreview: row.resultPreview,
    durationMs: row.durationMs,
    errorCode: row.errorCode,
    href: row.href,
    hrefLabel: row.hrefLabel,
  };
}

export function toCompactionDto(row: ContextCheckpointRow): AssistantCompaction {
  return {
    id: row.id,
    seq: row.seq,
    afterMessageId: row.afterMessageId,
    digest: row.digest,
    tokensBefore: row.tokensBefore,
    tokensAfter: row.tokensAfter,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toMessageDto(row: MessageRow): AssistantMessage {
  const actions = row.actions.map(toActionDto);
  const pending = actions.filter(
    (action) => action.state === 'proposed' || action.state === 'executing',
  ).length;
  return {
    id: row.id,
    role: row.role === 'user' ? 'user' : 'assistant',
    text: row.text,
    reasoning: row.reasoning,
    createdAt: row.createdAt.toISOString(),
    runId: row.runId,
    // «Печатает» — только для ответа ассистента и только пока прогон жив (#2056):
    // вопрос сотрудника не стримится, иначе при гонке GET /messages до создания
    // строки ответа клиент ломает восстановление после закрытия панели.
    streaming: row.role !== 'user' && (row.runStatus === 'running' || row.runStatus === 'queued'),
    errorCode: row.errorCode,
    toolCalls: row.toolCalls.map(toToolCallDto),
    notes: row.notes,
    workMs: workMsOf(row),
    actions,
    actionBatch: row.actionBatch
      ? {
          state:
            row.actionBatch.state === 'continued'
              ? 'continued'
              : row.actionBatch.state === 'closed'
                ? 'closed'
                : 'open',
          total: actions.length,
          decided: actions.length - pending,
          pending,
        }
      : null,
  };
}

/** Длительность работы над ответом (#1422): только у завершённого прогона. */
function workMsOf(row: MessageRow): number | null {
  if (row.role === 'user' || !row.runStartedAt || !row.runFinishedAt) return null;
  return Math.max(0, row.runFinishedAt.getTime() - row.runStartedAt.getTime());
}

const ACTION_STATES: readonly AssistantActionState[] = [
  'proposed',
  'executing',
  'executed',
  'cancelled',
  'failed',
  'undone',
];

/** Карточка действия (ADR-0048): форма одна для API, событий и ленты. */
export function toActionDto(row: ActionRow): AssistantAction {
  return {
    id: row.id,
    messageId: row.messageId,
    toolId: row.toolId,
    title: row.title,
    summary: row.summary,
    fields: actionFields(row.fields),
    consequences: row.consequences,
    undoable: row.undoable,
    automatic: row.automatic,
    state: normalizeActionState(row.state),
    resultPreview: row.resultPreview,
    href: row.href,
    hrefLabel: row.hrefLabel,
    errorCode: row.errorCode,
    createdAt: row.createdAt.toISOString(),
    executedAt: row.executedAt?.toISOString() ?? null,
    undoneAt: row.undoneAt?.toISOString() ?? null,
  };
}

export function toMemoryDto(row: MemoryRow): AssistantMemory {
  return {
    id: row.id,
    text: row.text,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Обрезает строку по UTF-16 без разрыва суррогатной пары на конце. */
function safeSliceUtf16(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let end = limit;
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return text.slice(0, end);
}

/** Поля карточки переживают схему БД: мусор отбрасывается, не 500. */
function actionFields(value: unknown): AssistantActionField[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 24).flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const label = entry.label;
    const fieldValue = entry.value;
    if (typeof label !== 'string' || typeof fieldValue !== 'string') return [];
    const value = safeSliceUtf16(fieldValue, 600);
    const fullValue =
      typeof entry.fullValue === 'string' && entry.fullValue.length > value.length
        ? safeSliceUtf16(entry.fullValue, MESSAGE_TEXT_MAX_LENGTH)
        : undefined;
    const rawLength = entry.fullLength;
    const fullLength =
      fullValue &&
      typeof rawLength === 'number' &&
      Number.isInteger(rawLength) &&
      rawLength > fullValue.length
        ? rawLength
        : undefined;
    return [
      {
        label: safeSliceUtf16(label, 60),
        value,
        ...(fullValue ? { fullValue } : {}),
        ...(fullLength ? { fullLength } : {}),
      },
    ];
  });
}

function normalizeActionState(state: string): AssistantActionState {
  if (state === 'undoing') return 'executing';
  return ACTION_STATES.includes(state as AssistantActionState)
    ? (state as AssistantActionState)
    : 'proposed';
}

export function toRunDto(row: RunRow): AssistantRun {
  return {
    id: row.id,
    sessionId: row.sessionId,
    status: normalizeRunStatus(row.status),
    model: row.modelId,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cachedInputTokens: row.cachedInputTokens,
    contextTokens: row.contextTokens,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function normalizeRunStatus(status: string): AssistantRun['status'] {
  switch (status) {
    case 'running':
    case 'completed':
    case 'failed':
    case 'cancelled':
      return status;
    default:
      return 'queued';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
