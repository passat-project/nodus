import { mapAction, type ActionDbRow } from './assistant-actions.repository.js';
import type {
  MemoryRow,
  MessageNoteRow,
  MessageRow,
  RunRow,
} from './assistant.repository.types.js';

/**
 * Маппинг строк Prisma в строки repository модуля assistant (сообщения, память,
 * прогоны). Вынесено из `assistant.repository.ts` по I5: запросы — там, форма
 * данных — здесь.
 */

export function mapMessage(row: {
  id: string;
  sessionId: string;
  runId: string | null;
  role: string;
  text: string;
  reasoning: string | null;
  errorCode: string | null;
  createdAt: Date;
  notes: unknown;
  run: { status: string; startedAt: Date | null; finishedAt: Date | null } | null;
  toolCalls: {
    id: string;
    runId: string;
    messageId: string | null;
    step: number;
    seq: number;
    toolId: string;
    title: string;
    status: string;
    args: unknown;
    resultPreview: string | null;
    durationMs: number | null;
    errorCode: string | null;
    href: string | null;
    hrefLabel: string | null;
  }[];
  actions: ActionDbRow[];
  actionBatch: { state: string } | null;
}): MessageRow {
  const actions = row.actions.map(mapAction);
  return {
    id: row.id,
    sessionId: row.sessionId,
    runId: row.runId,
    role: row.role,
    text: row.text,
    reasoning: row.reasoning,
    errorCode: row.errorCode,
    createdAt: row.createdAt,
    runStatus: row.run?.status ?? null,
    runStartedAt: row.run?.startedAt ?? null,
    runFinishedAt: row.run?.finishedAt ?? null,
    notes: parseMessageNotes(row.notes),
    toolCalls: row.toolCalls.map((call) => ({
      id: call.id,
      runId: call.runId,
      messageId: call.messageId,
      step: call.step,
      seq: call.seq,
      toolId: call.toolId,
      title: call.title,
      status: call.status,
      args: call.args,
      resultPreview: call.resultPreview,
      durationMs: call.durationMs,
      errorCode: call.errorCode,
      href: call.href,
      hrefLabel: call.hrefLabel,
    })),
    actions,
    actionBatch: row.actionBatch,
  };
}

/** Реплики из JSON-колонки: мусор отбрасывается, а не роняет историю диалога. */
export function parseMessageNotes(value: unknown): MessageNoteRow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const { step, text } = entry as { step?: unknown; text?: unknown };
    if (typeof step !== 'number' || !Number.isInteger(step) || step < 0) return [];
    if (typeof text !== 'string' || text.length === 0) return [];
    return [{ step, text }];
  });
}

export function mapMemory(row: {
  id: string;
  userId: string;
  text: string;
  sourceRunId: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): MemoryRow {
  return {
    id: row.id,
    userId: row.userId,
    text: row.text,
    sourceRunId: row.sourceRunId,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapRun(row: {
  id: string;
  sessionId: string;
  userId: string;
  status: string;
  continuationOfMessageId: string | null;
  providerId: string | null;
  modelId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  contextTokens: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
}): RunRow {
  return {
    id: row.id,
    sessionId: row.sessionId,
    userId: row.userId,
    status: row.status,
    continuationOfMessageId: row.continuationOfMessageId,
    providerId: row.providerId,
    modelId: row.modelId,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cachedInputTokens: row.cachedInputTokens,
    contextTokens: row.contextTokens,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    createdAt: row.createdAt,
  };
}
