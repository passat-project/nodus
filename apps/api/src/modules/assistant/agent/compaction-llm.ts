import { ASSISTANT_LIMITS } from '@nodus/contracts';
import type { PinoLogger } from 'nestjs-pino';

import type { ResolvedProvider } from '../providers/ai-settings.service.js';
import type {
  LlmChatRequest,
  LlmMessage,
  LlmToolDefinition,
} from '../providers/llm-provider.port.js';
import { addTokens } from './agent-runner.utils.js';
import { COMPACTION_PROMPT, buildDeterministicDigest, clipDigest } from './compaction.js';

/** Токены вызова суммаризации для лога cache-hit (#1489). */
export interface CompactionUsage {
  inputTokens: number | null;
  cachedInputTokens: number | null;
}

export interface CompactionSummary {
  digest: string;
  modelId: string | null;
  usage: CompactionUsage;
}

const EMPTY_USAGE: CompactionUsage = { inputTokens: null, cachedInputTokens: null };

/** Доля входных токенов суммаризации из KV-cache (%). */
export function compactionCacheHitPct(usage: CompactionUsage): number | null {
  if (!usage.inputTokens || usage.inputTokens <= 0 || usage.cachedInputTokens === null) {
    return null;
  }
  return Math.round((usage.cachedInputTokens / usage.inputTokens) * 1000) / 10;
}

/**
 * Cache-safe fork: тот же префикс/ tools[]/ sessionId, `tool_choice: none`,
 * при отказе — fallback без tools[] с транскриптом.
 */
export async function summarizeForkWithProvider(input: {
  resolved: ResolvedProvider;
  sessionId: string;
  history: readonly LlmMessage[];
  forkMessages: readonly LlmMessage[];
  tools: readonly LlmToolDefinition[];
  signal: AbortSignal;
  /** Сигнал отмены основного прогона: при его срабатывании fallback не запускается. */
  userSignal?: AbortSignal;
  logger: PinoLogger;
}): Promise<CompactionSummary> {
  const stopSignal = input.userSignal ?? input.signal;
  try {
    const { text, usage } = await collectSummary(
      input.resolved,
      {
        model: input.resolved.modelId,
        messages: [...input.forkMessages],
        tools: input.tools.length > 0 ? [...input.tools] : undefined,
        ...(input.tools.length > 0 ? { toolChoice: 'none' as const } : {}),
        sessionId: input.sessionId,
        temperature: 0,
        extra: { ...input.resolved.model.extra, max_tokens: 4_000 },
        signal: input.signal,
      },
      input.signal,
    );
    if (text.trim()) {
      return {
        digest: clipDigest(text, ASSISTANT_LIMITS.contextDigestMaxChars),
        modelId: input.resolved.modelId,
        usage,
      };
    }
    throw new Error('Empty compaction summary');
  } catch (error) {
    if (stopSignal.aborted) throw error;
    input.logger.warn({ err: error }, 'Cache-safe fork compaction failed, falling back');
  }
  return summarizeTranscriptWithProvider(input);
}

/** Fallback без tools[]: системный промпт суммаризатора + усечённый транскрипт. */
export async function summarizeTranscriptWithProvider(input: {
  resolved: ResolvedProvider;
  sessionId: string;
  history: readonly LlmMessage[];
  signal: AbortSignal;
  userSignal?: AbortSignal;
}): Promise<CompactionSummary> {
  const stopSignal = input.userSignal ?? input.signal;
  const lines: string[] = [];
  let used = 0;
  for (const message of [...input.history].reverse()) {
    if (message.role !== 'user' && message.role !== 'assistant') continue;
    const text = message.content?.trim();
    if (!text) continue;
    const line = `${message.role === 'user' ? 'СОТРУДНИК' : 'АССИСТЕНТ'}: ${text.slice(0, 6_000)}`;
    if (used + line.length > 60_000) break;
    lines.unshift(line);
    used += line.length;
  }
  if (!input.signal.aborted) {
    try {
      const { text, usage } = await collectSummary(
        input.resolved,
        {
          model: input.resolved.modelId,
          messages: [
            { role: 'system', content: COMPACTION_PROMPT },
            { role: 'user', content: lines.join('\n\n') || 'История пуста.' },
          ],
          sessionId: input.sessionId,
          temperature: 0,
          extra: { ...input.resolved.model.extra, max_tokens: 4_000 },
          signal: input.signal,
        },
        input.signal,
      );
      if (text.trim()) {
        return {
          digest: clipDigest(text, ASSISTANT_LIMITS.contextDigestMaxChars),
          modelId: input.resolved.modelId,
          usage,
        };
      }
    } catch (error) {
      if (stopSignal.aborted) throw error;
    }
  }
  if (stopSignal.aborted) {
    throw new Error('Compaction aborted');
  }
  return {
    digest: buildDeterministicDigest(input.history, ASSISTANT_LIMITS.contextDigestMaxChars),
    modelId: null,
    usage: EMPTY_USAGE,
  };
}

async function collectSummary(
  resolved: ResolvedProvider,
  request: LlmChatRequest,
  signal: AbortSignal,
): Promise<{ text: string; usage: CompactionUsage }> {
  let text = '';
  let inputTokens: number | null = null;
  let cachedInputTokens: number | null = null;
  for await (const event of resolved.provider.streamChat(request)) {
    if (signal.aborted) throw new Error('Compaction aborted');
    if (event.type === 'text.delta') {
      text += event.text;
      if (text.length > ASSISTANT_LIMITS.contextDigestMaxChars * 2) break;
    } else if (event.type === 'usage') {
      inputTokens = addTokens(inputTokens, event.inputTokens);
      cachedInputTokens = addTokens(cachedInputTokens, event.cachedInputTokens ?? null);
    }
  }
  return { text, usage: { inputTokens, cachedInputTokens } };
}
